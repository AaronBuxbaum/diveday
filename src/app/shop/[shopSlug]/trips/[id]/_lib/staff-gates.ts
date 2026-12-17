import { canPerson, canPersonActOnKind } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";

/** The staff gates the departure page draws controls from, each read live from the database. */
export async function readStaffGates(db: AppDb, shopId: string, personId: string) {
  const [canManageOrders, mayOverrideCertBlock, mayInviteFromWaitlist, mayDiscount] =
    await Promise.all([
      canPerson(db, shopId, personId, "manageOrders"),
      canPerson(db, shopId, personId, "overrideCertBlock"),
      canPersonActOnKind(db, shopId, personId, "seat_wanted"),
      canPerson(db, shopId, personId, "managePaymentSettings"),
    ]);
  return { canManageOrders, mayOverrideCertBlock, mayInviteFromWaitlist, mayDiscount };
}
