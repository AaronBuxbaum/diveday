import type { bookingPaymentEvents } from "@/db/schema";

type TrailEntry = Pick<
  typeof bookingPaymentEvents.$inferSelect,
  "sourceKind" | "checkoutId" | "orderId" | "sourceHeldCents"
>;

export function heldBySource(newestFirst: readonly TrailEntry[]): Map<string, number> {
  const held = new Map<string, number>();
  for (const { sourceKind, checkoutId, orderId, sourceHeldCents } of newestFirst) {
    if (sourceKind === "decision") break;
    const source = checkoutId ?? orderId ?? sourceKind ?? "unnamed";
    if (!held.has(source)) held.set(source, sourceHeldCents ?? 0);
  }
  return held;
}
