import type { AppDb } from "@/db/client";
import { shopHasFeatureOn } from "@/db/shop-setup/shop-switches";
import type { ActionGates } from "@/features/platform/server-action";

const promoCodesOn = (db: AppDb, shopId: string) => shopHasFeatureOn(db, shopId, "promoCodes");

export const promoGates: ActionGates = [
  { allow: "managePaymentSettings", refusal: { notice: "not-authorized", landing: ["promos"] } },
  { allow: promoCodesOn, refusal: { landing: ["promos"] } },
];
