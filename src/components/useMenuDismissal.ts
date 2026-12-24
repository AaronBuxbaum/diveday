"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * The one dismissal contract every disclosed staff menu shares — the header's
 * More menu, the phone dock's More sheet, and the identity menu each used to
 * carry a verbatim copy of this machinery, and three copies of subtle
 * event-listener logic drift the moment one learns something (a touch fix, a
 * focus rule) the others don't.
 *
 * While `open`:
 * - a pointerdown anywhere outside every ref in `inside` closes the menu — a
 *   stray tap simply dismisses, and a tap on another control both closes
 *   (pointerdown) and acts (click), so no second tap is ever owed;
 * - Escape closes and hands focus back to `returnFocus`, matching every other
 *   dismissible menu.
 *
 * Listeners exist only while open. `close` must be referentially stable (a
 * `useState` setter call wrapped in `useCallback`, or the setter itself),
 * because the effects list it as a dependency.
 */
export function useMenuDismissalEvents({
  open,
  close,
  inside,
  returnFocus,
  onEscape,
}: {
  open: boolean;
  close: () => void;
  /** What Escape does where it is not the same act as a tap elsewhere. */
  onEscape?: () => void;
  /** Everything a pointerdown may land on without dismissing. */
  inside: readonly React.RefObject<HTMLElement | null>[];
  /** Where Escape sends focus — the disclosure's own trigger. */
  returnFocus: React.RefObject<HTMLElement | null>;
}) {
  // A ref rather than a dependency: the `inside` array is rebuilt every
  // render, and re-subscribing listeners on each render defeats the
  // exists-only-while-open contract.
  const insideRef = useRef(inside);
  insideRef.current = inside;
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      for (const ref of insideRef.current) {
        if (ref.current?.contains(event.target)) return;
      }
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (escapeRef.current) return escapeRef.current();
      close();
      returnFocus.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close, returnFocus]);
}

/** Staff menus also close on navigation so Activity cannot restore an open menu. */
export function useMenuDismissal(options: Parameters<typeof useMenuDismissalEvents>[0]) {
  useMenuDismissalEvents(options);
  const { close } = options;
  const pathname = usePathname();
  // The address the menu last saw, not "has this effect run before": an
  // effect also re-runs when React un-hides a kept-alive route or replays one
  // after hydration, and neither of those is a navigation. Only a different
  // address closes, so a tap that opens the menu is never undone by an effect
  // that merely ran again.
  const seen = useRef(pathname);
  useEffect(() => {
    if (seen.current === pathname) return;
    seen.current = pathname;
    close();
  }, [pathname, close]);
}
