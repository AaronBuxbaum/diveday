import type { ActionGate } from "@/features/platform/server-action";

export function rentalInvoiceGate(): ActionGate {
  return { allow: "manageOrders", refusal: { notice: "not-authorized", landing: ["gear"] } };
}

export function workOrderBillGate(): ActionGate {
  return {
    allow: "manageOrders",
    refusal: { notice: "bill-not-authorized", landing: ["gear", "work-orders"] },
  };
}
