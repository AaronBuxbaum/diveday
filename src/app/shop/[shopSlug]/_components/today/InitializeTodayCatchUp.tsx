"use client";

import { useOnArrival } from "@/components/use-on-arrival";

/** The first view establishes a baseline without mutating during server render. */
export function InitializeTodayCatchUp({ action }: { action: () => Promise<void> }) {
  useOnArrival(() => void action());
  return null;
}
