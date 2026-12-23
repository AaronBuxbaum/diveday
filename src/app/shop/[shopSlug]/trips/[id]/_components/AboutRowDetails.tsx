"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { useOpenFloor } from "@/components/use-open-floor";

/**
 * **An About row opens on the server's say-so and never closes on it.**
 *
 * Each row's `open` is decided on the server — an outcome to show, or a
 * subject with open work — and a plain `<details open={…}>` therefore *drives*
 * the element both ways. Crew found the second direction: the row opens itself
 * because nobody is assigned, the staffer assigns somebody, and
 * `updateTripCrewAction`'s `revalidatePath` re-renders the page with the row
 * now settled — so React took the attribute back off and the panel shut while
 * they were still in it, one field short of setting the job that person is
 * doing (`e2e/trips.spec.ts`'s per-trip crew role).
 *
 * The server's answer is a floor, not a state: it can only ever open the row.
 * A reader's own tap is held in `onToggle`, so a later re-render cannot undo
 * it either — the failure `GearAndSizes` documents as "a `<details>` React
 * drives to `open={false}` cannot be opened by the reader's own tap", met from
 * the other side.
 *
 * The first paint is still the server's, attribute and all, so a row that must
 * be open before JavaScript arrives (the requirements row, fail-closed) is.
 *
 * `label` is the row's own label, the word its summary already shows, named
 * on the group so a screen reader entering the open editor hears whose it is
 * and a spec finds the row by its name rather than its id.
 *
 * **A link to the row, or to anything inside it, opens it** (`?view=edit#crew`
 * from a fix list, `#dives` from Roll call): the fragment's target is looked
 * up on arrival and on every hash change.
 */
export function AboutRowDetails({
  id,
  label,
  open = false,
  className,
  children,
}: {
  id: string;
  label: string;
  open: boolean | undefined;
  className?: string;
  children: ReactNode;
}) {
  const [isOpen, setIsOpen] = useOpenFloor(open);
  const ref = useRef<HTMLDetailsElement>(null);

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    const openOnHash = () => {
      const target = window.location.hash
        ? document.getElementById(decodeURIComponent(window.location.hash.slice(1)))
        : null;
      if (!target || !ref.current?.contains(target)) return;
      setIsOpen(true);
      target.scrollIntoView({ block: "start" });
    };
    openOnHash();
    window.addEventListener("hashchange", openOnHash);
    return () => window.removeEventListener("hashchange", openOnHash);
  }, [setIsOpen]);

  return (
    <details
      ref={ref}
      id={id}
      aria-label={label}
      open={isOpen}
      className={className}
      onToggle={(event) => setIsOpen(event.currentTarget.open)}
    >
      {children}
    </details>
  );
}
