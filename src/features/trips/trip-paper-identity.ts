import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asText } from "@/db/platform/sql-values";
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
      tripVersion: sql`${tripsWithDeleted}.xmin::text`.mapWith(asText),
      boatVersion: sql`${boats}.xmin::text`.mapWith(asText).nullable(),
      shopVersion: sql`${shops}.xmin::text`.mapWith(asText),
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
