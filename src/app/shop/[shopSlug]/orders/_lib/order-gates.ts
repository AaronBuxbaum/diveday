import type { ActionGate } from "@/features/platform/server-action";

export function voidInvoiceGate(): ActionGate {
  return { allow: "manageOrders", refusal: { notice: "void-failed", landing: ["orders"] } };
}
