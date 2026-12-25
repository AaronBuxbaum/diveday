"use client";

import { useEffect, useEffectEvent } from "react";
import { subscribeToReturningDiverClears } from "@/lib/bookings/returning-diver";

type OnClear = Parameters<typeof subscribeToReturningDiverClears>[0];

/** Hears a diver clear what this browser remembers of them, in any tab. */
export function useReturningDiverClears(onClear: OnClear): void {
  const cleared = useEffectEvent(onClear);
  useEffect(() => subscribeToReturningDiverClears((clear) => cleared(clear)), []);
}
