import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { ShopNotice } from "@/components/ui/outcome";
import type { getOrdersIndex } from "@/features/money/orders-index";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { formatMoneyCents, formatShortDate } from "@/lib/time/format";
import { markPaymentHoldHandledAction } from "../owed-money-actions";
import { FACT_SEPARATOR, NOTICE_ROWS, OPEN_TRIP_LINE, OPEN_TRIP_LINK } from "./notice-rows";

/** Show the unfinished money operation in shop language; keep its Stripe id
 * available on demand for lookup. The fallback avoids exposing raw enum values. */
const OPERATION_UNFINISHED_KEYS: Record<string, StaffMessageKey> = {
  checkout_session: "orders.index.paymentOps.unfinished.checkout_session",
  invoice: "orders.index.paymentOps.unfinished.invoice",
  refund: "orders.index.paymentOps.unfinished.refund",
};
const OPERATION_UNFINISHED_FALLBACK: StaffMessageKey = "orders.index.paymentOps.unfinished.other";

type StuckOperation = Awaited<
  ReturnType<typeof getOrdersIndex>
>["backOffice"]["stuckPaymentOperations"][number];

/** Keep this operational queue above filters in a bordered, danger-toned
 * panel; an empty queue adds no panel. */
export function stuckPaymentOperationsPanel({
  operations,
  shopSlug,
  locale,
  timeZone,
  t,
}: {
  operations: StuckOperation[];
  shopSlug: string;
  locale: Parameters<typeof formatShortDate>[1];
  timeZone: string;
  t: StaffTranslator;
}) {
  if (operations.length === 0) return null;
  return (
    <section
      id="payment-operations"
      aria-label={t("orders.index.paymentOps.sectionLabel")}
      className="mb-6 scroll-mt-6"
    >
      <ShopNotice tone="danger" role="status" persistent>
        <p className="font-medium">
          {t("orders.index.paymentOps.heading", { count: operations.length })}
        </p>
        <ul className={NOTICE_ROWS}>
          {operations.map(
            ({
              intent,
              tripId: opTripId,
              tripTitle,
              personName,
              paidAfterCancel,
              canMarkHandled,
            }) => (
              <li key={intent.id} className="group/op">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">
                    {paidAfterCancel
                      ? t("orders.index.paymentOps.paidAfterCancel", {
                          amount: formatMoneyCents(
                            paidAfterCancel.amountCents,
                            paidAfterCancel.currency,
                            locale,
                          ),
                          date: formatShortDate(intent.startedAt, locale, timeZone),
                        })
                      : t(OPERATION_UNFINISHED_KEYS[intent.kind] ?? OPERATION_UNFINISHED_FALLBACK, {
                          date: formatShortDate(intent.startedAt, locale, timeZone),
                        })}
                  </span>
                  {/* Keep the separator with the departure so phone wrapping
                    never starts the next line with a bullet. */}
                  {tripTitle || personName ? (
                    <span>{[tripTitle, personName].filter(Boolean).join(FACT_SEPARATOR)}</span>
                  ) : null}
                  {canMarkHandled && intent.orderId ? (
                    <span className={OPEN_TRIP_LINE}>
                      <Link
                        href={`/shop/${shopSlug}/orders/${intent.orderId}`}
                        className={OPEN_TRIP_LINK}
                      >
                        {t("orders.index.paymentOps.openOrder")}
                      </Link>
                    </span>
                  ) : opTripId ? (
                    <span className={OPEN_TRIP_LINE}>
                      <Link href={`/shop/${shopSlug}/trips/${opTripId}`} className={OPEN_TRIP_LINK}>
                        {t("orders.index.paymentOps.openTrip")}
                      </Link>
                    </span>
                  ) : null}
                </p>
                {canMarkHandled ? (
                  <form action={markPaymentHoldHandledAction} className="mt-2">
                    <input type="hidden" name="id" value={intent.id} />
                    <SubmitButton
                      pendingLabel={t("orders.index.paymentOps.markingHandled")}
                      className={buttonClass({ variant: "secondary" })}
                    >
                      {t("orders.index.paymentOps.markHandled")}
                    </SubmitButton>
                  </form>
                ) : null}
                {/* Keep the Stripe lookup id one tap away and monospaced for
                  accurate transcription. The 44px target uses the notice's
                  bottom padding only on the final row; other rows keep their
                  gap, and its focus ring clears the row above. */}
                {intent.stripeObjectId ? (
                  <details className="mt-1">
                    <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center text-xs text-muted underline underline-offset-2 group-last/op:-mb-3.5 [&::-webkit-details-marker]:hidden">
                      {t("orders.index.paymentOps.reference")}
                    </summary>
                    <code className="mt-1 block font-mono text-xs break-all text-muted group-last/op:mt-4.5">
                      {intent.stripeObjectId}
                    </code>
                  </details>
                ) : null}
              </li>
            ),
          )}
        </ul>
      </ShopNotice>
    </section>
  );
}
