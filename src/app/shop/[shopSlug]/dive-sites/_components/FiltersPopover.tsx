"use client";

import { type ReactNode, useCallback, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { useMenuDismissalEvents } from "@/components/useMenuDismissal";

/**
 * **The one "Filters" button**: the chips live behind it, so the page opens as a map, a search box
 * and one control rather than a wall of them.
 */
export function FiltersPopover({
  label,
  activeCount,
  children,
}: {
  label: string;
  activeCount: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    if (ref.current) ref.current.open = false;
  }, []);
  const closeOnFollowedLink = useCallback(
    (panel: HTMLDivElement) => {
      const followed = (event: MouseEvent) => {
        if (event.target instanceof Element && event.target.closest("a")) close();
      };
      panel.addEventListener("click", followed);
      return () => panel.removeEventListener("click", followed);
    },
    [close],
  );
  useMenuDismissalEvents({ open, close, inside: [ref], returnFocus: summaryRef });
  return (
    <details
      ref={ref}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="relative shrink-0"
    >
      <summary
        ref={summaryRef}
        className={`${buttonClass({ variant: "secondary" })} list-none gap-2 [&::-webkit-details-marker]:hidden`}
      >
        {label}
        {activeCount > 0 ? (
          <span className="grid size-5 place-items-center rounded-full bg-primary text-xs text-primary-foreground">
            {activeCount}
          </span>
        ) : null}
      </summary>
      <div
        ref={closeOnFollowedLink}
        className="absolute end-0 top-full z-20 mt-2 w-[min(24rem,calc(100vw-2rem))] space-y-4 rounded-xl border border-border bg-surface p-4 shadow-lg"
      >
        {children}
      </div>
    </details>
  );
}
