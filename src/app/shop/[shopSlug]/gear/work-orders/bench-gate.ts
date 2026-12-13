import { shopHasFeatureOn } from "@/db/shop-setup/shop-switches";
import type { ActionGate } from "@/features/platform/server-action";

/**
 * Gear servicing switched off (the Features page): every bench page lands on
 * the gear register, and so does a hand-built post, having written and sent
 * nothing.
 */
export const BENCH_GATE: ActionGate = {
  allow: (db, shopId) => shopHasFeatureOn(db, shopId, "workOrders"),
  refusal: { landing: ["gear"] },
};
