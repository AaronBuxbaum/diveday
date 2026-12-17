import {
  canPersonActOnKind,
  canPersonManageOrders,
  canPersonManagePaymentSettings,
  canPersonOverrideCertBlock,
} from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";

/** The staff gates the departure page draws controls from, each read live from the database. */
export async function readStaffGates(db: AppDb, shopId: string, personId: string) {
  const [canManageOrders, mayOverrideCertBlock, mayInviteFromWaitlist, mayDiscount] =
    await Promise.all([
      canPersonManageOrders(db, shopId, personId),
      canPersonOverrideCertBlock(db, shopId, personId),
      canPersonActOnKind(db, shopId, personId, "seat_wanted"),
      canPersonManagePaymentSettings(db, shopId, personId),
    ]);
  return { canManageOrders, mayOverrideCertBlock, mayInviteFromWaitlist, mayDiscount };
}
