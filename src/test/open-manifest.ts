import { manifestRevision } from "@/db/boarding/manifest-events";
import type { AppDb } from "@/db/client";

export async function manifestOpenOn(db: AppDb, shopId: string, tripId: string) {
  const openedAt = await manifestRevision(db, shopId, tripId);
  return {
    refreshes: async () => (await manifestRevision(db, shopId, tripId)) - openedAt,
  };
}
