import { readActiveStaffRoles } from "@/db/accounts/authz";
import type { ActionGate, ActionGates } from "@/features/platform/server-action";
import { isStaff } from "@/lib/accounts/authz";

export const raiseInvoiceGate: ActionGates = [
  { allow: "manageOrders", refusal: { notice: "not-authorized", landing: ["orders"] } },
];

export const refundQueueGate: ActionGates = [
  { allow: "refund", refusal: { notice: "not-authorized-refund", landing: ["orders"] } },
];

export function refundOrderGate(): ActionGate {
  return { allow: "refund", refusal: { notice: "not-authorized", landing: ["orders"] } };
}

export function voidInvoiceGate(): ActionGate {
  return { allow: "manageOrders", refusal: { notice: "void-failed", landing: ["orders"] } };
}

export function voidCounterGate(): ActionGate {
  return { allow: "refund", refusal: { notice: "void-not-authorized", landing: ["orders"] } };
}

export function localInvoiceGate(): ActionGate {
  return { allow: "manageOrders", refusal: { landing: ["orders"] } };
}

export function voidLocalOrderGate(): ActionGate {
  return { allow: "manageOrders", refusal: { notice: "local-order-invalid", landing: ["orders"] } };
}

export function liveStaffGate(): ActionGate {
  return {
    allow: async (db, shopId, personId) =>
      isStaff((await readActiveStaffRoles(db, shopId, personId)) ?? []),
    refusal: { landing: ["orders"] },
  };
}
