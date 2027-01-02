"use client";

import Link from "next/link";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { documentFonts } from "@/components/browser-support";
import {
  SEGMENT_CORNER,
  SEGMENT_RAISED,
  segmentClass,
  segmentedGridTrackClass,
} from "@/components/ui/segmented";

/**
 * A small set of sibling destinations as a sunken track with one animated pill
 * (`docs/design/forms-and-controls.md#segmented-choices-segmentedcontrol`); real links in a named
 * `<nav>`, wrapping into equal columns. Layout and corners live in `segmented.ts`.
 */
export type SegmentedControlItem = {
  key: string;
  /** Resolved copy from a bundle. */
  label: ReactNode;
  /** Shown below `sm`; only where the full name is visible elsewhere on the same screen. */
  shortLabel?: ReactNode;
  href: string;
};

/** The width floor protects short labels such as SDI. */
const SIZE_CLASS = "min-h-11 min-w-11 px-2.5 text-sm";

/**
 * The columns a track needs, or `null` while every option fits on one line at the widest one's
 * width. Measures by inline styles put back in the same layout pass, so nothing paints between.
 */
function columnsFor(nav: HTMLElement, count: number): number | null {
  const options = [...nav.querySelectorAll<HTMLElement>("[data-key]")];
  if (options.length < 2) return null;
  const style = nav.getAttribute("style");
  nav.style.display = "flex";
  nav.style.flexWrap = "nowrap";
  nav.style.maxWidth = "none";
  nav.style.width = "max-content";
  for (const option of options) option.style.flex = "none";
  const widest = Math.max(...options.map((option) => option.getBoundingClientRect().width));
  nav.style.width = "100%";
  const room = nav.getBoundingClientRect().width;
  for (const option of options) option.style.flex = "";
  if (style === null) nav.removeAttribute("style");
  else nav.setAttribute("style", style);
  const track = getComputedStyle(nav);
  const px = (value: string) => Number.parseFloat(value) || 0;
  const frame =
    px(track.paddingLeft) +
    px(track.paddingRight) +
    px(track.borderLeftWidth) +
    px(track.borderRightWidth);
  const gap = px(track.columnGap);
  const oneLine = options.length * widest + (options.length - 1) * gap + frame;
  // Half a pixel of slack, so a rounding error never flips a fitting track to a grid.
  if (oneLine <= room + 0.5) return null;
  const inner = room - frame;
  const fit = Math.max(1, Math.min(count, Math.floor((inner + gap) / (widest + gap))));
  // Balanced over the lines: five in room for four are 3 + 2.
  return Math.ceil(count / Math.ceil(count / fit));
}

type PillBox = { left: number; top: number; width: number; height: number };

function movePill(
  nav: HTMLElement,
  pill: HTMLElement,
  currentKey: string | null,
  lastBox: { current: PillBox | null },
  animate: boolean,
) {
  let current: HTMLElement | null = null;
  for (const option of nav.querySelectorAll<HTMLElement>("[data-key]")) {
    if (option.dataset.key === currentKey) current = option;
  }
  if (!current) {
    pill.style.opacity = "0";
    lastBox.current = null;
    return;
  }
  const navBox = nav.getBoundingClientRect();
  const box = current.getBoundingClientRect();
  // Snap both edges to the viewport's device-pixel grid, then convert to the track's padding
  // edge; snapping in track coordinates or size alone drifts.
  const trackStyle = getComputedStyle(nav);
  const borderLeft = Number.parseFloat(trackStyle.borderLeftWidth) || 0;
  const borderTop = Number.parseFloat(trackStyle.borderTopWidth) || 0;
  const dpr = window.devicePixelRatio || 1;
  const snap = (value: number) => Math.round(value * dpr) / dpr;
  const originLeft = navBox.left + borderLeft;
  const originTop = navBox.top + borderTop;
  const edgeLeft = snap(box.left);
  const edgeTop = snap(box.top);
  const next = {
    left: edgeLeft - originLeft,
    top: edgeTop - originTop,
    width: snap(box.left + box.width) - edgeLeft,
    height: snap(box.top + box.height) - edgeTop,
  };
  pill.style.opacity = "1";
  pill.style.left = `${next.left}px`;
  pill.style.top = `${next.top}px`;
  pill.style.width = `${next.width}px`;
  pill.style.height = `${next.height}px`;
  const prev = lastBox.current;
  lastBox.current = next;
  if (!animate || !prev || next.width === 0 || next.height === 0) return;
  const dx = prev.left - next.left;
  const dy = prev.top - next.top;
  const sx = prev.width / next.width;
  const sy = prev.height / next.height;
  if (dx === 0 && dy === 0 && sx === 1 && sy === 1) return;
  // Invert: the reflow between the two writes separates "set" from "transition to".
  pill.style.transition = "none";
  pill.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
  void pill.offsetWidth;
  pill.style.transition = "";
  pill.style.transform = "";
}

function watchTrack(nav: HTMLElement, currentKey: string | null, remeasure: () => void) {
  // Remeasure once fonts load, without motion.
  let live = true;
  void documentFonts()?.ready.then(() => {
    if (live) remeasure();
  });
  // The viewport can move the track without resizing it.
  const onViewportResize = () => remeasure();
  // Transforms do not notify ResizeObserver, so remeasure when a pressed option settles.
  const onOptionTransformSettled = (event: TransitionEvent) => {
    if (
      event.propertyName === "transform" &&
      event.target instanceof HTMLElement &&
      event.target.dataset.key === currentKey
    ) {
      remeasure();
    }
  };
  nav.addEventListener("transitionend", onOptionTransformSettled);
  nav.addEventListener("transitioncancel", onOptionTransformSettled);
  const removeOptionListeners = () => {
    nav.removeEventListener("transitionend", onOptionTransformSettled);
    nav.removeEventListener("transitioncancel", onOptionTransformSettled);
  };
  window.addEventListener("resize", onViewportResize);
  if (typeof ResizeObserver === "undefined") {
    return () => {
      live = false;
      window.removeEventListener("resize", onViewportResize);
      removeOptionListeners();
    };
  }
  // Each option is observed too: one can change width while the track keeps its size.
  const observer = new ResizeObserver(() => remeasure());
  observer.observe(nav);
  for (const option of nav.querySelectorAll<HTMLElement>("[data-key]")) observer.observe(option);
  return () => {
    live = false;
    window.removeEventListener("resize", onViewportResize);
    removeOptionListeners();
    observer.disconnect();
  };
}

export function SegmentedControl({
  ariaLabel,
  items,
  currentKey,
  fill = false,
  currentIsLink = false,
  ariaCurrentValue = "page",
  scroll,
  className = "",
}: {
  ariaLabel: string;
  items: readonly SegmentedControlItem[];
  /** Null marks nothing current. */
  currentKey: string | null;
  fill?: boolean;
  /** For options that are views of the same page rather than routes. */
  currentIsLink?: boolean;
  ariaCurrentValue?: "page" | "true";
  /** `false` holds scroll position across a view switch. */
  scroll?: boolean;
  className?: string;
}) {
  const navRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  // The pill's last box, the "first" of the FLIP.
  const lastBox = useRef<PillBox | null>(null);
  const [pillReady, setPillReady] = useState(false);
  const [columns, setColumns] = useState<number | null>(null);
  const placePill = useRef<(animate: boolean) => void>(() => {});

  useLayoutEffect(() => {
    const nav = navRef.current;
    const pill = pillRef.current;
    if (!nav || !pill) return;

    const place = (animate: boolean) => movePill(nav, pill, currentKey, lastBox, animate);

    placePill.current = place;
    place(true);
    setPillReady(true);
    return watchTrack(nav, currentKey, () => place(false));
  }, [currentKey]);

  const placedColumns = useRef(columns);
  // A layout effect, so the first paint is already the right shape.
  const count = items.length;
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (nav) setColumns(columnsFor(nav, count));
    // A change of shape moves the options without resizing the track, so re-place the pill.
    if (placedColumns.current === columns) return;
    placedColumns.current = columns;
    placePill.current(false);
  });
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setColumns(columnsFor(nav, count)));
    observer.observe(nav);
    return () => observer.disconnect();
  }, [count]);

  // Block-level `grid`, never `inline-grid`, so margins still collapse; `w-fit` gives content width
  // and `1fr` columns make every option the same width. Its own compositor layer keeps the border
  // consistent.
  const track = `relative will-change-transform ${
    columns !== null
      ? segmentedGridTrackClass
      : `${segmentedGridTrackClass} grid-flow-col auto-cols-fr${fill ? "" : " w-fit max-w-full"}`
  } ${className}`
    .replace(/\s+/g, " ")
    .trim();
  return (
    <nav
      ref={navRef}
      aria-label={ariaLabel}
      className={track}
      style={
        columns !== null ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined
      }
    >
      {/* First in the tree so every option paints above it; invisible until measured. */}
      <span
        ref={pillRef}
        aria-hidden="true"
        className={`pointer-events-none absolute ${SEGMENT_CORNER} transition-transform ease-out-soft [transform-origin:top_left] ${SEGMENT_RAISED}`}
        style={{ opacity: 0 }}
      />
      {items.map((item) => (
        <SegmentOption
          key={item.key}
          item={item}
          active={item.key === currentKey}
          raised={!pillReady}
          currentIsLink={currentIsLink}
          ariaCurrentValue={ariaCurrentValue}
          scroll={scroll}
        />
      ))}
    </nav>
  );
}

function SegmentOption({
  item,
  active,
  raised,
  currentIsLink,
  ariaCurrentValue,
  scroll,
}: {
  item: SegmentedControlItem;
  active: boolean;
  raised: boolean;
  currentIsLink: boolean;
  ariaCurrentValue: "page" | "true";
  scroll: boolean | undefined;
}) {
  const cls = `relative inline-flex pressable items-center justify-center whitespace-nowrap ${SIZE_CLASS} ${segmentClass(
    {
      selected: active,
      raised,
    },
  )}`;
  // `hidden` is `display: none`, so exactly one form is in the accessibility tree.
  const content =
    item.shortLabel === undefined ? (
      item.label
    ) : (
      <>
        <span className="sm:hidden">{item.shortLabel}</span>
        <span className="max-sm:hidden">{item.label}</span>
      </>
    );
  if (active && !currentIsLink) {
    return (
      <span data-key={item.key} aria-current={ariaCurrentValue} className={cls}>
        {content}
      </span>
    );
  }
  return (
    <Link
      href={item.href}
      data-key={item.key}
      scroll={scroll}
      aria-current={active ? ariaCurrentValue : undefined}
      className={cls}
    >
      {content}
    </Link>
  );
}
