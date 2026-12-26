"use client";

import { useEffect, useEffectEvent } from "react";

/** The URL's fragment, unescaped and without its `#`; a malformed one is handed over as written. */
function currentFragment(): string {
  const raw = window.location.hash.slice(1);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Hands over the fragment the reader landed on: once on arrival (and again whenever `revisit`
 * changes, for a target that was not listed yet), then on every hash change. No fragment, no call.
 */
export function useLandedFragment(
  onLand: (fragment: string, how: "arrival" | "change") => void,
  revisit = "",
): void {
  const land = (how: "arrival" | "change") => {
    const fragment = currentFragment();
    if (fragment) onLand(fragment, how);
  };
  const arrive = useEffectEvent((_revisit: string) => land("arrival"));
  const change = useEffectEvent(() => land("change"));
  useEffect(() => arrive(revisit), [revisit]);
  useEffect(() => {
    const changed = () => change();
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
}

/**
 * Hands over the fragment of a pressed link to this same page, before the browser scrolls to it: a
 * second press of a link already followed changes no hash.
 */
export function usePressedFragmentLink(onPress: (fragment: string) => void): void {
  const pressed = useEffectEvent(onPress);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement)) return;
      const to = new URL(link.href);
      if (to.origin === window.location.origin && to.pathname === window.location.pathname)
        pressed(to.hash.slice(1));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
}
