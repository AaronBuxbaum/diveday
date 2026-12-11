import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { boats, shops, tripsWithDeleted } from "@/db/schema/index";

/** Row versions detect edits even when an identity changes A → B → A. */
export async function readTripPaperIdentity(db: DbExecutor, shopId: string, tripId: string) {
  const [identity] = await db
    .select({
      tripId: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      boatId: tripsWithDeleted.boatId,
      vesselName: boats.name,
      shopName: shops.name,
      timezone: shops.timezone,
      tripVersion: sql<string>`${tripsWithDeleted}.xmin::text`,
      boatVersion: sql<string | null>`${boats}.xmin::text`,
      shopVersion: sql<string>`${shops}.xmin::text`,
    })
    .from(tripsWithDeleted)
    .innerJoin(shops, eq(shops.id, tripsWithDeleted.shopId))
    .leftJoin(boats, and(eq(boats.id, tripsWithDeleted.boatId), eq(boats.shopId, shopId)))
    .where(
      and(
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    );
  return identity ?? null;
}
