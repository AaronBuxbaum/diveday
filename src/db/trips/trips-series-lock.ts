import { and, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { shops, tripSeries } from "@/db/schema";

export async function lockTripSeries(tx: DbExecutor, shopId: string, seriesId: string) {
  const [run] = await tx
    .select({ series: tripSeries, timeZone: shops.timezone })
    .from(tripSeries)
    .innerJoin(shops, eq(shops.id, tripSeries.shopId))
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1)
    .for("no key update", { of: tripSeries });
  return run ?? null;
}
