import { sql } from "drizzle-orm";
import { check, type PgColumn } from "drizzle-orm/pg-core";

type OrderStampColumns = {
  status: PgColumn;
  paidAt: PgColumn;
  voidedAt: PgColumn;
  refundedAt: PgColumn;
  amountPaidCents: PgColumn;
  refundedCents: PgColumn;
};

export function orderLifecycleChecks(table: OrderStampColumns) {
  return [
    check(
      "orders_void_stamped",
      sql`(${table.status}::text = 'void') = (${table.voidedAt} is not null)`,
    ),
    check(
      "orders_paid_stamped",
      sql`${table.status}::text not in ('paid', 'partly_refunded', 'refunded') or ${table.paidAt} is not null`,
    ),
    check(
      "orders_refunded_stamped",
      sql`${table.status}::text not in ('partly_refunded', 'refunded') or ${table.refundedAt} is not null`,
    ),
    check(
      "orders_refunded_holds_nothing",
      sql`${table.status}::text <> 'refunded' or ${table.amountPaidCents} = 0`,
    ),
    check(
      "orders_refunded_gave_money_back",
      sql`${table.status}::text <> 'refunded' or ${table.refundedCents} > 0`,
    ),
    check(
      "orders_partly_refunded_holds_money",
      sql`${table.status}::text <> 'partly_refunded' or (${table.amountPaidCents} > 0 and ${table.refundedCents} > 0)`,
    ),
  ];
}

export function checkoutCompletedStamped(table: { status: PgColumn; completedAt: PgColumn }) {
  return check(
    "booking_checkouts_completed_stamped",
    sql`(${table.status}::text = 'completed') = (${table.completedAt} is not null)`,
  );
}
