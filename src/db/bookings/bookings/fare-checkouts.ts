import { and, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { checkoutBookingsOfEitherPurpose, checkoutsOfEitherPurpose } from "@/db/schema";

/** Expire a pending checkout that quoted this seat's fare; one already completed is money that moved, and stays. */
export async function withdrawPendingFareCheckouts(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<void> {
  const linked = tx
    .select({ id: checkoutBookingsOfEitherPurpose.checkoutId })
    .from(checkoutBookingsOfEitherPurpose)
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.bookingId, bookingId),
      ),
    );
  await tx
    .update(checkoutsOfEitherPurpose)
    .set({ status: "expired" })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.shopId, shopId),
        eq(checkoutsOfEitherPurpose.status, "pending"),
        eq(checkoutsOfEitherPurpose.purpose, "fare"),
        inArray(checkoutsOfEitherPurpose.id, linked),
      ),
    );
}
