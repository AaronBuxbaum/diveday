import { and, eq, isNull } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import { tripHelpRequests, tripsWithDeleted } from "@/db/schema/index";

/** All writers take departure -> request -> crew locks; FK desk lines need the departure too. */
export async function lockHelpRequestDeparture(
  tx: AppTransaction,
  shopId: string,
  requestId: string,
): Promise<boolean> {
  const [trip] = await tx
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .innerJoin(tripHelpRequests, eq(tripHelpRequests.tripId, tripsWithDeleted.id))
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripHelpRequests.shopId, shopId),
        eq(tripHelpRequests.id, requestId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .limit(1)
    .for("update", { of: tripsWithDeleted });
  return Boolean(trip);
}
