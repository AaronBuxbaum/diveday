"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useRef } from "react";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { DoorChevron } from "@/components/ui/ledger";
import { useOpenFloor } from "@/components/use-open-floor";

/** **One door per file group, at every width.** */
export function DiverFileGroupDisclosure({
  id,
  label,
  summary,
  summaryTone = "muted",
  detail,
  open = false,
  stacked = false,
  href,
  children,
}: {
  id: string;
  label: string;
  /** Omit when the row has nothing to say at a glance. */
  summary: string | undefined;
  /**
   * `warning` for a summary standing on somebody's *word* rather than on anything the shop has seen
   * — the treatment `certificationSummaryUnchecked` already earns on the wait list and the deal
   * list, and the reason the glossary says a self-declared card "must never be scanned as a plain
   * level".
   */
  summaryTone?: "muted" | "warning" | "danger";
  /**
   * **The one line a gap needs beyond its fact**, under the row: the departure it blocks, and the
   * reason when the fact alone cannot say it (a specialty the trip needs, beside the cards the
   * diver does hold).
   */
  detail?: string;
  open?: boolean;
  /** Put a long summary on its own, label-aligned line below `sm`. */
  stacked?: boolean;
  /**
   * **A plain row that is a door to a page**: a signed waiver has nothing to open onto, but it has
   * its own record.
   */
  href?: string;
  /** What the group opens onto. */
  children?: ReactNode;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  /** **The server's `open` is a floor, not a state.** */
  const [isOpen, setIsOpen] = useOpenFloor(open);

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    const openHashTarget = () => {
      const rawHash = window.location.hash.slice(1);
      if (!rawHash || !detailsRef.current) return;

      let targetId = rawHash;
      try {
        targetId = decodeURIComponent(rawHash);
      } catch {
        // Keep the raw hash if a malformed escape was supplied.
      }

      const target = document.getElementById(targetId);
      if (!target || !detailsRef.current.contains(target)) return;

      detailsRef.current.open = true;
      // …and tell React, so its own idea of `open` cannot disagree with the
      // element's. The `toggle` this mutation fires is asynchronous, and until
      // it lands React still believes the group is shut.
      setIsOpen(true);
      // **The scroll waits for the body to be there.** `open` lands at once, but the group's body
      // arrives on a transition: `::details-content` goes from `content-visibility: hidden` to
      // visible a frame or so later (globals.css, "the disclosure's body arrives"), and a
      // `scrollIntoView` aimed into a subtree the renderer is still skipping moves nothing at all —
      // no scroll, no error, and the control the fix promised sits one line below the fold.
      let framesWaited = 0;
      const scrollOnceRendered = () => {
        const rendered =
          typeof target.checkVisibility === "function" ? target.checkVisibility() : true;
        if (!rendered && framesWaited < 60) {
          framesWaited += 1;
          // allow-effects: over the limit when the rule was set
          window.requestAnimationFrame(scrollOnceRendered);
          return;
        }
        // `start`, as a fragment load does natively: `nearest` stopped as soon as the target's last
        // line was on screen, so the inbox's door to a message left that message at the foot of the
        // viewport, 21px from where the record opened (the target's own `scroll-mt-*` keeps it
        // clear of the sticky header).
        target.scrollIntoView({ block: "start" });
        const focusTarget =
          target instanceof HTMLElement && target.tabIndex >= 0
            ? target
            : target.querySelector<HTMLElement>(
                "button, a, input, select, textarea, [tabindex]:not([tabindex='-1'])",
              );
        focusTarget?.focus({ preventScroll: true });
      };
      // allow-effects: over the limit when the rule was set
      window.requestAnimationFrame(scrollOnceRendered);
    };

    openHashTarget();
    window.addEventListener("hashchange", openHashTarget);
    return () => window.removeEventListener("hashchange", openHashTarget);
  }, [setIsOpen]);

  // `flex-wrap` rather than a phone-only column: the caret and the label keep the first line and
  // only the fact drops beneath them, which a `flex-col` would have put the caret on a line of its
  // own to achieve.
  const summaryLayoutClass = stacked ? "max-sm:flex-wrap max-sm:py-2" : "";
  const labelFloorClass = stacked ? "min-w-0 sm:min-w-max" : "min-w-0";
  const toneClass =
    summaryTone === "danger"
      ? "font-medium text-danger"
      : summaryTone === "warning"
        ? "font-medium text-warning-strong"
        : "text-muted";
  // Wraps under the label, on the column the label starts on (the caret's 12px
  // plus the row's 12px gap), so it reads as the row's second line.
  const detailLine = detail ? (
    <span className="ms-6 basis-full text-sm text-muted">{detail}</span>
  ) : null;
  const rowWrapClass = detail ? "flex-wrap gap-y-1" : "";
  const summaryFactClass = stacked
    ? `min-w-0 max-w-full text-sm ${toneClass} tabular-nums max-sm:ms-6 max-sm:basis-full max-sm:whitespace-normal max-sm:break-words sm:text-end`
    : `shrink-0 text-sm ${toneClass} tabular-nums`;

  if (children == null || children === false) {
    return (
      <section
        aria-label={label}
        className={`${href ? "relative hover:bg-surface-sunken/50" : ""} -mx-2 border-b border-border px-2 first:border-t`}
        data-testid={`diver-file-group-${id}`}
      >
        <div
          className={`flex min-h-13 items-center gap-3 py-3 ${summaryLayoutClass} ${rowWrapClass}`.trim()}
        >
          <span aria-hidden="true" className="size-3 shrink-0" />
          <h2 id={id} className={`${labelFloorClass} flex-1 scroll-mt-24 text-base font-medium`}>
            {href ? (
              // Stretched over the row, so the whole row is the target.
              <Link href={href} className="after:absolute after:inset-0">
                {label}
              </Link>
            ) : (
              label
            )}
          </h2>
          {href ? <DoorChevron className="sm:order-last" /> : null}
          {summary ? <span className={summaryFactClass}>{summary}</span> : null}
          {detailLine}
        </div>
      </section>
    );
  }

  return (
    <section aria-label={label} className="-mx-2 border-b border-border px-2 first:border-t">
      <details
        ref={detailsRef}
        // `|| undefined` rather than a bare `false`: React writes an attribute it has been given
        // and removes one it has not, so a literal `open={false}` makes this element React's to
        // drive — and the reveal a fragment navigation performs on a closed ancestor then has React
        // holding the opposite opinion.
        open={isOpen || undefined}
        onToggle={(event) => setIsOpen(event.currentTarget.open)}
        className="group/diver-file"
        data-testid={`diver-file-group-${id}`}
      >
        <summary
          aria-controls={`${id}-content`}
          className={`flex min-h-13 cursor-pointer items-center gap-3 py-3 ${summaryLayoutClass} ${rowWrapClass}`.trim()}
        >
          <DisclosureCaret className="shrink-0 text-muted group-open/diver-file:rotate-90" />
          <h2 id={id} className={`${labelFloorClass} flex-1 scroll-mt-24 text-base font-medium`}>
            {label}
          </h2>
          {summary ? <span className={summaryFactClass}>{summary}</span> : null}
          {detailLine}
        </summary>
        <div id={`${id}-content`} className="pb-6">
          {children}
        </div>
      </details>
    </section>
  );
}
