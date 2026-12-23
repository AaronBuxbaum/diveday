import { and, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { boardingObservations } from "@/db/schema";

export async function spendOpenSightingsOfSeat(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
  now: Date,
) {
  await tx
    .update(boardingObservations)
    .set({ state: "applied", conflictCode: null, settledAt: now })
    .where(
      and(
        eq(boardingObservations.shopId, shopId),
        eq(boardingObservations.bookingId, bookingId),
        inArray(boardingObservations.state, ["pending", "conflict"]),
      ),
    );
}
