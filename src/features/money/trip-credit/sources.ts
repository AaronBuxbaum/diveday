import { inArray, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bookingPaymentEvents,
  checkoutBookingsOfEitherPurpose,
  divePackageEntitlements,
  orders,
  paymentOperationIntents,
} from "@/db/schema";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";

/** Past and pending sources also count: a late provider receipt must not collide with credit. */
export function unsupportedTripCreditSource(shopId: string, bookingId: string | AnyPgColumn) {
  return sql`(
    exists(select 1 from ${bookingPaymentEvents} where ${bookingPaymentEvents.shopId} = ${shopId} and ${bookingPaymentEvents.bookingId} = ${bookingId}
      and (${bookingPaymentEvents.amountCents} > 0
        or (${bookingPaymentEvents.provider} is not null and ${bookingPaymentEvents.provider} not in ('trip_credit', 'trip_credit_returned'))
        or (${bookingPaymentEvents.provider} is null and ${inArray(bookingPaymentEvents.status, [...capturedPaymentStatuses, "refunded"])})))
    or exists(select 1 from ${checkoutBookingsOfEitherPurpose} where ${checkoutBookingsOfEitherPurpose.shopId} = ${shopId} and ${checkoutBookingsOfEitherPurpose.bookingId} = ${bookingId})
    or exists(select 1 from ${orders} where ${orders.shopId} = ${shopId} and ${orders.bookingId} = ${bookingId})
    or exists(select 1 from ${divePackageEntitlements} where ${divePackageEntitlements.shopId} = ${shopId} and ${divePackageEntitlements.bookingId} = ${bookingId})
    or exists(select 1 from ${paymentOperationIntents} where ${paymentOperationIntents.shopId} = ${shopId} and ${paymentOperationIntents.bookingId} = ${bookingId})
  )`;
}
