"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";
import { useHydrated } from "@/components/use-hydrated";

const MAX_FRAMES_WAITED = 60;

const FIRST_CONTROL = "button, a, input, select, textarea, [tabindex]:not([tabindex='-1'])";

function hashTargetIn(container: HTMLElement): HTMLElement | null {
  const rawHash = window.location.hash.slice(1);
  if (!rawHash) return null;
  let targetId = rawHash;
  try {
    targetId = decodeURIComponent(rawHash);
  } catch {
    // Keep the raw hash if a malformed escape was supplied.
  }
  const target = document.getElementById(targetId);
  return target && container.contains(target) ? target : null;
}

/**
 * **The scroll waits for the body to be there.** `open` lands at once, but a disclosure's body
 * arrives on a transition: `::details-content` goes from `content-visibility: hidden` to visible a
 * frame or so later (globals.css, "the disclosure's body arrives"), and a `scrollIntoView` aimed
 * into a subtree the renderer is still skipping moves nothing at all — no scroll, no error, and
 * the control the fix promised sits one line below the fold.
 */
function landOn(target: HTMLElement) {
  let framesWaited = 0;
  const scrollOnceRendered = () => {
    const rendered = typeof target.checkVisibility === "function" ? target.checkVisibility() : true;
    if (!rendered && framesWaited < MAX_FRAMES_WAITED) {
      framesWaited += 1;
      window.requestAnimationFrame(scrollOnceRendered);
      return;
    }
    // `start`, as a fragment load does natively: `nearest` stopped as soon as the target's last
    // line was on screen, so the inbox's door to a message left that message at the foot of the
    // viewport, 21px from where the record opened (the target's own `scroll-mt-*` keeps it
    // clear of the sticky header).
    target.scrollIntoView({ block: "start" });
    const focusTarget =
      target.tabIndex >= 0 ? target : target.querySelector<HTMLElement>(FIRST_CONTROL);
    focusTarget?.focus({ preventScroll: true });
  };
  window.requestAnimationFrame(scrollOnceRendered);
}

/**
 * Opens a closed `<details>` when the URL's fragment names something inside it, on arrival and on
 * every later hash change, then scrolls to the target and focuses its first control. `onReveal`
 * tells the caller's own `open` state before the element's asynchronous `toggle` does.
 */
export function useHashTargetReveal(
  details: RefObject<HTMLDetailsElement | null>,
  onReveal: () => void,
): void {
  const revealed = useEffectEvent(onReveal);
  const live = useHydrated();
  useEffect(() => {
    if (!live) return;
    const reveal = () => {
      const element = details.current;
      const target = element && hashTargetIn(element);
      if (!target) return;
      element.open = true;
      revealed();
      landOn(target);
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, [details, live]);
}
