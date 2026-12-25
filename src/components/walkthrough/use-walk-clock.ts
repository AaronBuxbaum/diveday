"use client";

import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import { setWalkPhase, type WalkBeat, walkList } from "./walk-list";

/** A beat with nothing to do before its tap waits this long (ms) on its first screen. */
const DEFAULT_LEAD_MS = 700;

/** The tap itself, from a fingertip landing to the finished screen (ms). */
const TAP_MS = 1800;

/**
 * Card 1 holds its first frame this long before its beat starts, so a reader lands on the shop's
 * page and has time to look at it before it moves (ms).
 */
const FIRST_CARD_HOLD_MS = 7000;

/** How long the finished screen stays for reading (ms), about a hundred seconds a walk. */
const HOLD_AFTER_MS = 4200;

/**
 * Plays a beat through its phases on the walk's list and fills its segment of the bar, then calls
 * `onBeatEnd`. Stopped, it holds the frame it reached; a new `index` starts an empty segment on
 * its first frame.
 */
export function useWalkClock({
  rootRef,
  fillRef,
  index,
  beat,
  running,
  onBeatEnd,
}: {
  rootRef: RefObject<HTMLElement | null>;
  fillRef: RefObject<HTMLElement | null>;
  index: number;
  beat: WalkBeat | undefined;
  running: boolean;
  onBeatEnd: () => void;
}): void {
  // How full the current beat's segment is, 0 to 1.
  const progress = useRef(0);
  // What is left of the first card's hold on its first frame, in ms.
  const intro = useRef(0);
  const endBeat = useEffectEvent(onBeatEnd);

  useEffect(() => {
    progress.current = 0;
    intro.current = index === 0 ? FIRST_CARD_HOLD_MS : 0;
    walkList(rootRef.current)?.toggleAttribute("data-walk-idle", intro.current > 0);
    if (fillRef.current) fillRef.current.style.transform = "scaleX(0)";
    setWalkPhase(rootRef.current, "before");
  }, [rootRef, fillRef, index]);

  useEffect(() => {
    walkList(rootRef.current)?.toggleAttribute("data-walk-still", !running);
  }, [rootRef, running]);

  useEffect(() => {
    if (!running) return;
    const lead = beat?.lead ?? DEFAULT_LEAD_MS;
    const tapMs = beat?.tapMs ?? TAP_MS;
    const beatMs = lead + tapMs + (beat?.hold ?? HOLD_AFTER_MS);
    const tapAt = lead / beatMs;
    const afterAt = (lead + tapMs) / beatMs;
    walkList(rootRef.current)?.style.setProperty("--walk-tap-ms", `${tapMs}ms`);
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      if (intro.current > 0) {
        intro.current -= now - last;
        last = now;
        if (intro.current <= 0) walkList(rootRef.current)?.removeAttribute("data-walk-idle");
        frame = window.requestAnimationFrame(tick);
        return;
      }
      progress.current = Math.min(1, progress.current + (now - last) / beatMs);
      last = now;
      if (fillRef.current) fillRef.current.style.transform = `scaleX(${progress.current})`;
      setWalkPhase(
        rootRef.current,
        progress.current >= afterAt ? "after" : progress.current >= tapAt ? "tap" : "before",
      );
      if (progress.current >= 1) {
        endBeat();
        return;
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [rootRef, fillRef, running, beat]);
}
