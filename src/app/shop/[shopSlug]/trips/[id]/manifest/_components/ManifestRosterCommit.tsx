"use client";
import { useRosterCommitted } from "@/components/use-roster-committed";

/** Acknowledge the committed server view containing both the roster and paper. */
export function ManifestRosterCommit(props: {
  tripId: string;
  renderId: string;
  renderToken: string | undefined;
  checkpoint: string;
}) {
  useRosterCommitted(props);
  return null;
}
