"use client";

import { useEffect } from "react";
import { watchRollCallTouches } from "./roll-call-touch-guard";

/** Counts the contacts on the glass from mount, so `wasMultiTouch()` can judge the next press. */
export function useRollCallTouchWatch(): void {
  useEffect(() => watchRollCallTouches(), []);
}
