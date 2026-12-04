import type { AppDb } from "../../db/client";
import { seedFailedRefund } from "./seed-failed-refund";
import { seedOwedAfterCancel } from "./seed-owed-after-cancel";
import { seedPaidAfterClose } from "./seed-paid-after-close";

/**
 * Money the shop owes back, two ways: 2b. a diver paid on a checkout DiveDay
 * had already closed (issue #2335); 2c. a refund Stripe accepted and later
 * reported failed (issue #2291); 2d. a diver canceled a counter-paid seat and is owed it back.
 */
export async function seedOwedMoney(db: AppDb, shopId: string, now: Date): Promise<void> {
  await seedPaidAfterClose(db, shopId, now);
  await seedFailedRefund(db, shopId, now);
  await seedOwedAfterCancel(db, shopId);
}
