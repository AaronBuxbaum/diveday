"use client";

import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { TapButton } from "@/components/ui/TapButton";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { useDialogBehaviour } from "@/components/ui/useDialogBehaviour";
import { motionMs } from "@/lib/platform/motion";

export type LayerAnchor = "center" | "bottom" | "top";

const SCRIM_CLASS: Record<LayerAnchor, string> = {
  center: "items-center justify-center bg-foreground/25 px-4 backdrop-blur-[2px]",
  // A wash, not a curtain: the page behind stays readable under a palette.
  top: "items-start justify-center bg-foreground/25 px-4 pt-[12vh] backdrop-blur-[2px]",
  bottom: "items-end bg-foreground/30 backdrop-blur-sm",
};

/**
 * The scrim every dismissible layer draws, closing only when the scrim itself is hit. The caller
 * portals it and spreads `useDialogBehaviour` on its panel.
 */
export function LayerScrim({
  anchor,
  closing,
  onDismiss,
  children,
}: {
  anchor: LayerAnchor;
  closing: boolean;
  onDismiss: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`fixed inset-0 z-50 flex ${SCRIM_CLASS[anchor]} ${closing ? "animate-fade-out" : "animate-fade-in"}`}
    >
      <TapButton
        aria-hidden="true"
        tabIndex={-1}
        onClick={onDismiss}
        className="absolute inset-0 -z-10 cursor-default"
      />
      {children}
    </div>
  );
}

/** No dismissal: the session-ended screen. */
export const LAYER_LOCK_CLASS = "fixed inset-0 z-50 grid place-items-center bg-surface p-6";

/**
 * A small centred dialog for a short form off the page flow. Overlays are drawn only in this file
 * (`fullScreenOverlay` lint rule). Portalled, so a transformed ancestor never becomes the containing
 * block for `position: fixed`.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { mounted, closing, dialogProps } = useDialogBehaviour({
    open,
    onClose,
    containerRef: dialogRef,
    exitMs: motionMs("base"),
  });

  if (!mounted) return null;

  return createPortal(
    <LayerScrim anchor="center" closing={closing} onDismiss={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        {...dialogProps}
        aria-labelledby={titleId}
        // Never taller than the screen: a fixed layer does not scroll, so the body scrolls inside.
        className={`flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col rounded-panel border border-border bg-surface shadow-2xl outline-none ${closing ? "animate-scale-out" : "animate-scale-in"} ${className}`}
      >
        <h2 id={titleId} className={`${SECTION_TITLE_CLASS} shrink-0 px-5 pt-5 sm:px-6 sm:pt-6`}>
          {title}
        </h2>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
          {children}
        </div>
      </div>
    </LayerScrim>,
    document.body,
  );
}
