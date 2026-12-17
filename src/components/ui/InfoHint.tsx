"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DiveDayIcon } from "@/components/DiveDayIcon";

/** Gap to the trigger, and margin to the viewport edge. */
const PANEL_GAP = 8;
const VIEWPORT_MARGIN = 16;
/** Matches `w-72` below. */
const PANEL_WIDTH = 288;

/**
 * A hint opened on hover, focus or tap; the description stays in the DOM for `aria-describedby`.
 * Portalled and clamped to the viewport, away from transformed `<details>` ancestors.
 */
export function InfoHint({
  label,
  detail,
  className = "",
}: {
  label: string;
  detail: string;
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLSpanElement>(null);
  // The described node is in server HTML; portalled after hydration.
  const [portalled, setPortalled] = useState(false);
  useEffect(() => setPortalled(true), []);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    // The rect is the 20px glyph; the 44px target is an `::after` outside it.
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(PANEL_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2);
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rect.left, window.innerWidth - width - VIEWPORT_MARGIN),
    );
    const below = rect.bottom + PANEL_GAP;
    const estimatedHeight = Math.max(panelRef.current?.offsetHeight ?? 0, 64);
    const top =
      below + estimatedHeight > window.innerHeight - VIEWPORT_MARGIN
        ? Math.max(VIEWPORT_MARGIN, rect.top - PANEL_GAP - estimatedHeight)
        : below;
    setPosition({ left, top });
  }, []);

  const show = useCallback(() => {
    place();
    setOpen(true);
  }, [place]);
  const hide = useCallback(() => setOpen(false), []);

  // A `fixed` panel does not travel with the page, so anything that moves the page dismisses it.
  useEffect(() => {
    if (!open) return;
    window.addEventListener("scroll", hide, { passive: true, capture: true });
    window.addEventListener("resize", hide, { passive: true });
    return () => {
      window.removeEventListener("scroll", hide, { capture: true });
      window.removeEventListener("resize", hide);
    };
  }, [open, hide]);

  const panel = (
    <span
      key={id}
      ref={panelRef}
      id={id}
      role="note"
      style={position ? { left: position.left, top: position.top } : undefined}
      className={`pointer-events-none fixed top-0 start-0 z-50 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-surface p-3 text-xs leading-relaxed font-normal text-muted shadow-lg transition-opacity ${
        open && position ? "visible opacity-100" : "invisible opacity-0"
      }`}
    >
      {detail}
    </span>
  );

  return (
    <span className={`inline-flex align-middle ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-describedby={id}
        aria-controls={id}
        aria-expanded={open}
        onClick={() => (open ? hide() : show())}
        onPointerEnter={show}
        onPointerLeave={hide}
        onFocus={show}
        onBlur={hide}
        className="relative inline-flex size-5 items-center justify-center rounded-full text-muted transition-colors after:absolute after:-inset-3 after:rounded-full after:content-[''] hover:text-primary focus-visible:text-primary"
      >
        {/* An icon, not a "?": a text marker would be copy. */}
        <DiveDayIcon name="info" className="size-5 shrink-0" />
      </button>
      {portalled ? createPortal(panel, document.body) : panel}
    </span>
  );
}
