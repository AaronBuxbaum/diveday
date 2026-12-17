"use client";

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";

/**
 * FilterChips' row, which scrolls the current chip on screen when it arrives or changes
 * (docs/design/pixel-craft.md, class 10). Sets the row's own `scrollLeft`: `scrollIntoView` would
 * move the page, which a view change must not. Measured from rendered boxes, so RTL works.
 */
export function FilterChipsScroller({
  activeKey,
  className,
  children,
}: {
  /** The row scrolls again when it changes. */
  activeKey: string | undefined;
  className: string;
  children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  // Chips scrolled past the start, so the row shows it runs back.
  const [before, setBefore] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `activeKey` is the trigger — the chip it names is found in the DOM, not read from the value.
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    bringCurrentChipOnScreen(el);
    const updateMore = () => {
      const rtl = getComputedStyle(el).direction === "rtl";
      const remaining = el.scrollWidth - el.clientWidth - Math.abs(el.scrollLeft);
      setMore(remaining > 2 && !rtl);
      setBefore(Math.abs(el.scrollLeft) > 2 && !rtl);
    };
    updateMore();
    el.addEventListener("scroll", updateMore, { passive: true });
    if (typeof ResizeObserver === "undefined")
      return () => el.removeEventListener("scroll", updateMore);
    // A row narrowed later scrolls once as it starts to overflow, never on a later resize.
    let overflowed = el.scrollWidth > el.clientWidth;
    const observer = new ResizeObserver(() => {
      const overflows = el.scrollWidth > el.clientWidth;
      if (overflows && !overflowed) bringCurrentChipOnScreen(el);
      overflowed = overflows;
      updateMore();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", updateMore);
    };
  }, [activeKey]);

  return (
    <div className="relative min-w-0">
      <div ref={row} className={className}>
        {children}
      </div>
      {before ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -start-4 inset-y-0 flex w-6 items-center justify-start bg-background ps-1 text-muted sm:hidden"
        >
          <DisclosureCaret className="rotate-180" />
        </span>
      ) : null}
      {more ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -end-4 inset-y-0 flex w-6 items-center justify-end bg-background pe-1 text-muted sm:hidden"
        >
          <DisclosureCaret direction="right" />
        </span>
      ) : null}
    </div>
  );
}

function bringCurrentChipOnScreen(el: HTMLElement) {
  if (el.scrollWidth <= el.clientWidth) return;
  const active = el.querySelector<HTMLElement>('[aria-current="true"]');
  if (!active) return;

  const style = getComputedStyle(el);
  const rtl = style.direction === "rtl";
  const padStart = Number.parseFloat(style.paddingInlineStart) || 0;
  const padEnd = Number.parseFloat(style.paddingInlineEnd) || 0;
  const box = el.getBoundingClientRect();
  const chip = active.getBoundingClientRect();
  const innerLeft = box.left + el.clientLeft;
  const innerRight = innerLeft + el.clientWidth;

  const fromStart = rtl ? innerRight - chip.right : chip.left - innerLeft;
  if (fromStart >= padStart && fromStart + chip.width <= el.clientWidth - padEnd) return;

  const target = Math.abs(el.scrollLeft) + fromStart - padStart;
  el.scrollLeft = rtl ? -target : target;
}
