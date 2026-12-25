"use client";

import { useEffect, useEffectEvent, useState } from "react";

/**
 * The part of a page its address fragment names. A fragment that arrives while a control matching
 * `held` is pressed waits for the release, so the press still lands on what it was made on.
 */
export function useFragmentChoice({
  choose,
  fallback,
  held,
  onChosen,
}: {
  choose: (fragment: string) => string | null;
  fallback: string;
  held: string;
  onChosen: (choice: string) => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [pending, setPending] = useState(false);
  const read = useEffectEvent(
    (otherwise: string) => choose(window.location.hash.slice(1)) ?? otherwise,
  );
  const announce = useEffectEvent(onChosen);

  useEffect(() => {
    let pendingFrame: number | null = null;
    let pendingChoice: string | null = null;
    let listeningForRelease = false;
    const cancelPendingFrame = () => {
      if (pendingFrame === null) return;
      window.cancelAnimationFrame(pendingFrame);
      pendingFrame = null;
    };
    const removeReleaseListeners = () => {
      if (!listeningForRelease) return;
      document.removeEventListener("pointerup", applyAfterRelease, true);
      document.removeEventListener("pointercancel", applyAfterRelease, true);
      listeningForRelease = false;
    };
    const applyAfterRelease = () => {
      cancelPendingFrame();
      pendingFrame = window.requestAnimationFrame(() => {
        pendingFrame = null;
        // A second pointer may still be holding a control.
        if (document.querySelector(held)) return;
        const choice = pendingChoice;
        pendingChoice = null;
        removeReleaseListeners();
        setPending(false);
        if (choice !== null) setChosen(choice);
      });
    };
    const sync = () => {
      cancelPendingFrame();
      const next = read(fallback);
      if (!document.querySelector(held)) {
        pendingChoice = null;
        removeReleaseListeners();
        setPending(false);
        setChosen(next);
        return;
      }
      pendingChoice = next;
      setPending(true);
      if (listeningForRelease) return;
      document.addEventListener("pointerup", applyAfterRelease, true);
      document.addEventListener("pointercancel", applyAfterRelease, true);
      listeningForRelease = true;
    };
    setHydrated(true);
    sync();
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      cancelPendingFrame();
      removeReleaseListeners();
    };
  }, [fallback, held]);

  useEffect(() => {
    if (chosen) announce(chosen);
  }, [chosen]);

  return { chosen, hydrated, pending };
}
