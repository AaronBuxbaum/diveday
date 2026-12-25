import type { AppDb } from "@/db/client";
import { shopHasFeatureOn } from "@/db/shop-setup/shop-switches";
import type { ActionGate } from "@/features/platform/server-action";

const workOrdersOn = (db: AppDb, shopId: string) => shopHasFeatureOn(db, shopId, "workOrders");

/**
 * Gear servicing switched off (the Features page): every bench page lands on the gear register, and
 * so does a hand-built post, having written and sent nothing.
 */
export const BENCH_GATE: ActionGate = {
  allow: workOrdersOn,
  refusal: { landing: ["gear"] },
};
