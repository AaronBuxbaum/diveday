import { onTestFinished } from "vitest";
import { subscribeManifestEvents } from "@/db/boarding/manifest-events";

/** A departure's manifest open in this process: how many times a write told it to refresh. */
export function manifestOpenOn(shopId: string, tripId: string) {
  let refreshes = 0;
  onTestFinished(
    subscribeManifestEvents(shopId, tripId, () => {
      refreshes += 1;
    }),
  );
  return { refreshes: () => refreshes };
}
