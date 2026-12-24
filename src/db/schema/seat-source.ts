import { sql } from "drizzle-orm";
import { check, integer, type PgColumn, pgEnum, uuid } from "drizzle-orm/pg-core";
import { SEAT_SOURCE_KINDS } from "@/lib/money/seat-source";

export const seatSourceKind = pgEnum("seat_source_kind", SEAT_SOURCE_KINDS);

export const seatSourceColumns = () => ({
  sourceKind: seatSourceKind("source_kind"),
  checkoutId: uuid("checkout_id"),
  orderId: uuid("order_id"),
  sourceHeldCents: integer("source_held_cents"),
});

type PaymentEventColumns = Record<
  | keyof ReturnType<typeof seatSourceColumns>
  | "manualHeldCents"
  | "amountCents"
  | "provider"
  | "providerRef"
  | "status",
  PgColumn
>;

export function paymentEventChecks(table: PaymentEventColumns) {
  return [
    check(
      "booking_payment_events_manual_held_check",
      sql`${table.manualHeldCents} >= 0 and (${table.amountCents} is null or ${table.manualHeldCents} <= ${table.amountCents})`,
    ),
    check(
      "booking_payment_events_amount_nonnegative",
      sql`${table.amountCents} is null or ${table.amountCents} >= 0`,
    ),
    check(
      "booking_payment_events_stripe_capture_evidence",
      sql`${table.provider} is distinct from 'stripe' or ${table.status} not in ('deposit_paid', 'paid', 'partly_refunded') or (${table.amountCents} is not null and ${table.providerRef} is not null)`,
    ),
    check(
      "booking_payment_events_source_named",
      sql`(${table.checkoutId} is not null) = (${table.sourceKind} is not distinct from 'checkout') and (${table.orderId} is not null) = (${table.sourceKind} is not distinct from 'order')`,
    ),
    check(
      "booking_payment_events_source_held",
      sql`case when ${table.sourceKind} is null then ${table.sourceHeldCents} is null when ${table.sourceKind} in ('checkout', 'order') then ${table.sourceHeldCents} is not null and ${table.sourceHeldCents} >= 0 when ${table.sourceKind} = 'hand' then coalesce(${table.sourceHeldCents}, 0) >= 0 else ${table.sourceHeldCents} is not distinct from 0 end`,
    ),
  ];
}
