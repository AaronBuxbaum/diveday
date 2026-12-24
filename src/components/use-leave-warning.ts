"use client";

import { useEffect, useEffectEvent } from "react";
import { fieldOf } from "@/lib/platform/unknown-value";

/** Asks before the reader leaves the page while `unsaved` says there is a draft to lose. */
export function useLeaveWarning(warning: string | undefined, unsaved: () => boolean): void {
  const warn = useEffectEvent(unsaved);
  useEffect(() => {
    if (!warning) return;
    function unload(event: BeforeUnloadEvent) {
      if (!warn()) return;
      event.preventDefault();
      event.returnValue = "";
    }
    // The Navigation API also catches browser Back and Forward. A click
    // fallback covers same-app links in browsers without that API.
    const navigation =
      "navigation" in window && window.navigation instanceof EventTarget
        ? window.navigation
        : undefined;
    function navigate(event: Event) {
      const destination = fieldOf(event, "destination");
      if (
        !event.cancelable ||
        !fieldOf(destination, "sameDocument") ||
        fieldOf(event, "hashChange")
      )
        return;
      if (warn() && !window.confirm(warning)) event.preventDefault();
    }
    function click(event: MouseEvent) {
      if (
        navigation ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.target || link.download) return;
      const target = new URL(link.href, window.location.href);
      if (
        target.origin !== window.location.origin ||
        (target.pathname === window.location.pathname && target.search === window.location.search)
      )
        return;
      if (warn() && !window.confirm(warning)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", unload);
    navigation?.addEventListener("navigate", navigate);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      navigation?.removeEventListener("navigate", navigate);
      document.removeEventListener("click", click, true);
    };
  }, [warning]);
}
