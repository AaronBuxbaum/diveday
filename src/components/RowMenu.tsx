"use client";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { MENU_PANEL } from "@/components/ui/menu";
import { TapButton } from "@/components/ui/TapButton";
import { useHydrated } from "@/components/use-hydrated";
import { useMenuDismissal } from "@/components/useMenuDismissal";

/**
 * **A row's "⋯": one glyph that opens a short list of acts beside itself.**
 *
 * The schedule board's row menu (`WeekBoard`'s `RowActions`) set the
 * behaviour, and every row menu in the app now shares it:
 *
 * - the list opens directly under its button, end-aligned, as a floating
 *   panel over the rows below — it never pushes the row taller or reflows
 *   what sits beside it; horizontal placement stays inside the viewport
 *   when a narrow layout puts the trigger near its edge;
 * - when the list would run under the foot of the screen (or the phone tab
 *   bar), it opens upward from the "⋯" instead; a scroll or resize changes its
 *   side only once it stops fitting there, so an act never leaves the pointer;
 * - a second tap on the "⋯" closes it, as does Escape (focus goes back to the
 *   "⋯") or a tap anywhere else (`useMenuDismissal`).
 *
 * The Reviews "⋯" used to be a `<details>` whose list opened *inside* the row:
 * the row grew, the review text and Publish slid down, and a second `<details>` nested in it for Hide
 * stretched the row again. That is the bug this replaces.
 *
 * The panel's content is the caller's — rows built with `menuRowClass(…,
 * { gutter: false })`, or a small form. A function child receives `close`, so
 * an act inside can shut the list it was chosen from.
 */
export function RowMenu({
  label,
  triggerText,
  panelClassName = "w-48",
  open: controlledOpen,
  onOpenChange,
  onClosed,
  children,
}: {
  /** The "⋯" button's accessible name, naming the row it belongs to. */
  label: string;
  /** Visible label for a conventional text disclosure. */
  triggerText?: string;
  /** The panel's width; a list of acts is `w-48`, a form inside it wider. */
  panelClassName?: string;
  /** An owning row editor may reopen the panel when a refused action returns. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Called whenever the list shuts, however it shut — to reset a panel's view. */
  onClosed?: () => void;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const setOpen = useCallback((next: boolean) => {
    setInternalOpen(next);
    onOpenChangeRef.current?.(next);
  }, []);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const close = useCallback(() => {
    setOpen(false);
    onClosedRef.current?.();
  }, [setOpen]);
  useMenuDismissal({ open, close, inside: [rootRef], returnFocus: triggerRef });
  const panelRef = useRef<HTMLDivElement>(null);
  const placePanel = useRef(() => {});
  const [upward, setUpward] = useState(false);
  const openedUpward = useRef(false);
  const [inlineEnd, setInlineEnd] = useState(0);
  const [maxHeight, setMaxHeight] = useState<number>();

  // Measured before paint, so a list near the foot never flashes downward
  // first. The tab bar is fixed over the foot below `lg` (`--tabbar-h`), and a
  // list that opened under it would hide its last act — Delete, on the Inbox.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) {
      openedUpward.current = false;
      setUpward(false);
      setInlineEnd(0);
      return;
    }
    const positionPanel = () => {
      const trigger = triggerRef.current?.getBoundingClientRect();
      const height = Math.max(panel.scrollHeight, panel.getBoundingClientRect().height);
      if (!trigger || height === 0) return;
      const floor = window.innerHeight - tabBarHeight(panel);
      const below = Math.max(44, floor - trigger.bottom - 24);
      const above = Math.max(44, trigger.top - 24);
      const stillFitsAbove = openedUpward.current && height <= above - topBarHeight();
      const opensUpward = stillFitsAbove || (height > below && above > below);
      openedUpward.current = opensUpward;
      setUpward(opensUpward);
      setMaxHeight(opensUpward ? above : below);

      // The trigger may wrap to the left on a phone. Measure the unanimated
      // width, then clamp the normal end alignment inside the viewport.
      // Deriving from the root (not the already-shifted panel) also lets an
      // open menu return to its normal alignment after a resize.
      const root = rootRef.current?.getBoundingClientRect();
      if (!root) return;
      const width = panel.offsetWidth;
      const rtl = getComputedStyle(panel).direction === "rtl";
      const left = rtl ? root.left : root.right - width;
      const containedLeft = Math.max(
        16,
        Math.min(left, document.documentElement.clientWidth - width - 16),
      );
      setInlineEnd(rtl ? containedLeft - root.left : root.right - containedLeft - width);
    };
    placePanel.current = positionPanel;
    // A scroll moves the "⋯" against the fixed tab bar as surely as a resize
    // does: a list that opened downward mid-page slid under the bar as the
    // reader scrolled on, hiding every act but the last
    // (`staff-date-requests-row-menu`). Captured, so a scroll inside any
    // scrolling ancestor counts too.
    const scrollOptions = { capture: true, passive: true } as const;
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, scrollOptions);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(positionPanel);
    observer?.observe(panel);
    return () => {
      window.removeEventListener("resize", positionPanel);
      window.removeEventListener("scroll", positionPanel, scrollOptions);
      observer?.disconnect();
      placePanel.current = () => {};
    };
  }, [open]);
  useLayoutEffect(() => placePanel.current());

  // The first act takes focus as the list opens, so a keyboard reader lands in
  // the list they opened, and Escape hands it back to the "⋯".
  const live = useHydrated();
  useEffect(() => {
    if (!open || !live) return;
    panelRef.current
      ?.querySelector<HTMLElement>(
        "button:not(:disabled), a[href], select:not(:disabled), input:not([type='hidden']):not(:disabled), textarea:not(:disabled)",
      )
      ?.focus({ preventScroll: true });
  }, [open, live]);

  return (
    // The trigger and the panel share one root, so a tap on the "⋯" counts as
    // inside and only its own click toggles. `data-row-menu-open` lets the
    // row's slot lift itself over the rows below while the list is out
    // (`LedgerRow`'s trailing slot).
    <div
      ref={rootRef}
      data-row-menu-open={open ? "" : undefined}
      className={`relative ${open ? "z-20" : ""}`.trim()}
    >
      <TapButton
        ref={triggerRef}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
        className={buttonClass({ variant: "ghost", size: triggerText ? "sm" : "icon-sm" })}
      >
        {triggerText ? (
          <>
            {triggerText}
            <DisclosureCaret direction="down" />
          </>
        ) : (
          <DiveDayIcon name="more" className="size-4" />
        )}
      </TapButton>
      {open ? (
        <div
          hidden={!open}
          ref={panelRef}
          id={panelId}
          data-row-menu=""
          style={{ insetInlineEnd: inlineEnd, maxHeight }}
          className={`absolute end-0 z-20 max-h-[calc(100dvh-var(--tabbar-h,0px)-2rem)] overflow-y-auto ${upward ? "bottom-full mb-1" : "top-full mt-1"} max-w-[calc(100vw-2rem)] animate-scale-in ${MENU_PANEL} ${panelClassName}`}
        >
          {typeof children === "function" ? children(close) : children}
        </div>
      ) : null}
    </div>
  );
}

/** The phone tab bar's height in px, read off `--tabbar-h` (`0px` from `lg` up). */
function tabBarHeight(element: HTMLElement): number {
  const raw = getComputedStyle(element).getPropertyValue("--tabbar-h").trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  if (raw.endsWith("rem")) {
    return value * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  }
  return value;
}

function topBarHeight(): number {
  const inset = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
  return Number.isFinite(inset) ? inset : 0;
}
