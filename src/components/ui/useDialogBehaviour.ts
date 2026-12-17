"use client";

import { useEffect, useEffectEvent } from "react";
import { useExitAnimation } from "@/components/useExitAnimation";
import { useFocusTrap } from "@/components/useFocusTrap";

/** Spread, never spelled; `role="dialog"` stays at the call site, where Biome's ARIA rules read it. */
const DIALOG_PANEL_PROPS = {
  "aria-modal": "true",
  tabIndex: -1,
} as const;

/** Inert while the exit animation plays, so Tab cannot reach a dismissed panel. */
const CLOSING_DIALOG_PANEL_PROPS = { ...DIALOG_PANEL_PROPS, inert: true } as const;

/**
 * One keyboard contract for every modal layer: focus held while open and returned on close (to
 * `triggerRef` when given), Escape closes, mounted through its exit, optional scroll lock.
 */
export function useDialogBehaviour({
  open,
  onClose,
  containerRef,
  triggerRef,
  exitMs,
  lockScroll = false,
}: {
  open: boolean;
  onClose: () => void;
  containerRef: React.RefObject<HTMLElement | null>;
  triggerRef?: React.RefObject<HTMLElement | null>;
  exitMs: number;
  lockScroll?: boolean;
}): {
  mounted: boolean;
  closing: boolean;
  dialogProps: typeof DIALOG_PANEL_PROPS | typeof CLOSING_DIALOG_PANEL_PROPS;
} {
  useFocusTrap(open, containerRef);
  const { mounted, closing } = useExitAnimation(open, exitMs);

  const close = useEffectEvent(onClose);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // After `useFocusTrap`, so its restore runs first and the trigger wins.
  // biome-ignore lint/correctness/useExhaustiveDependencies: triggerRef is a stable ref object.
  useEffect(() => {
    if (!open || !triggerRef) return;
    return () => triggerRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!lockScroll || !mounted) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [lockScroll, mounted]);

  return {
    mounted,
    closing,
    dialogProps: closing ? CLOSING_DIALOG_PANEL_PROPS : DIALOG_PANEL_PROPS,
  };
}
