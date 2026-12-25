"use client";

import { useLayoutEffect } from "react";
import { markManifestRosterCommitted } from "./manifest-stale-generation";

/** Marks a server-rendered roster as on screen, before paint, until it is replaced. */
export function useRosterCommitted({
  tripId,
  renderId,
  renderToken,
  checkpoint,
}: {
  tripId: string;
  renderId: string;
  renderToken: string | undefined;
  checkpoint: string;
}): void {
  useLayoutEffect(() => {
    if (!renderToken) return;
    return markManifestRosterCommitted(tripId, renderId, renderToken, checkpoint);
  }, [tripId, renderId, renderToken, checkpoint]);
}
