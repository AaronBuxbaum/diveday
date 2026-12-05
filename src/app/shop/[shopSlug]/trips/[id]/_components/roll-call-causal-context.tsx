"use client";

import { createContext, type ReactNode, useContext } from "react";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";

const Context = createContext<Record<string, RollCallCausalContext>>({});

/** The departure and checkpoint on screen, so a tap with no signal can queue on this phone. */
type LiveRollCallTrip = { tripId: string; checkpoint: RollCallCheckpoint };
const TripContext = createContext<LiveRollCallTrip | null>(null);

export function RollCallCausalProvider({
  contexts,
  trip,
  children,
}: {
  contexts: Record<string, RollCallCausalContext>;
  trip?: LiveRollCallTrip;
  children: ReactNode;
}) {
  return (
    <Context value={contexts}>
      <TripContext value={trip ?? null}>{children}</TripContext>
    </Context>
  );
}

export function useRollCallCausalContext(field: string, id: string) {
  return useContext(Context)[`${field}:${id}`];
}

export function useLiveRollCallTrip() {
  return useContext(TripContext);
}
