"use client";

import { useFrameHeightReport } from "@/components/use-frame-height-report";

/**
 * Tells the loader on the shop's site how tall this widget is, so the frame it sits in grows to fit
 * and never scrolls inside the page (Harbor — ADR 20260901-diveday-reimagined).
 */
export function EmbedHeightReporter({ empty = false }: { empty?: boolean }) {
  useFrameHeightReport(empty);
  return null;
}
