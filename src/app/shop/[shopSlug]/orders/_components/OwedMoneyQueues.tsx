import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { ShopNotice } from "@/components/ui/outcome";
import type {
  FailedRefund,
  OwedCancellationRefund,
  OwedShopCancellationRefund,
} from "@/db/platform/unfinished";
import type { PaidAfterCloseCheckout } from "@/features/money/checkouts-paid-after-close";
import { refundFailureReasonOf } from "@/features/money/payments";
import type { UnattributedRefund } from "@/features/money/unattributed-refunds";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { owedAfterCancelIsADecision } from "@/lib/money/owed-after-cancel";
import { formatMoneyCents, formatShortDate, joinFacts } from "@/lib/time/format";
import { matchStripeRefundAction, refundPaidAfterCloseAction } from "../actions";
import {
  keepCancelledSeatMoneyAction,
  markOwedCancellationReturnedAction,
  refundFailedRefundAgainAction,
  refundOwedCancellationAction,
} from "../owed-money-actions";
import { FACT_SEPARATOR, NOTICE_ROWS, OPEN_TRIP_LINE, OPEN_TRIP_LINK } from "./notice-rows";

/**
 * The Orders index's money queues as one card, "Money that needs you", in the order a shop works
 * them: money held on cancelled seats, money paid after a checkout closed, refunds made in Stripe
 * waiting for a seat, and refunds that failed.
 */
export function MoneyOwedQueues({
  queues,
  ...shared
}: Omit<QueueProps<never>, "queue"> & {
  queues: {
    owedRefunds: OwedShopCancellationRefund[];
    owedCancellationRefunds: OwedCancellationRefund[];
    paidAfterClose: PaidAfterCloseCheckout[];
    unattributedRefunds: UnattributedRefund[];
    failedRefunds: FailedRefund[];
  };
}) {
  const count =
    queues.owedRefunds.length +
    queues.owedCancellationRefunds.length +
    queues.paidAfterClose.length +
    queues.unattributedRefunds.length +
    queues.failedRefunds.length;
  if (count === 0) return null;
  return (
    <ShopNotice tone="warning" role="status" className="mb-6">
      <h2 className="font-semibold">{shared.t("orders.index.moneyNeedsYou.heading")}</h2>
      <div className="mt-3 space-y-6">
        <OwedCancellationRefundsQueue queue={queues.owedCancellationRefunds} {...shared} />
        <OwedRefundsQueue queue={queues.owedRefunds} {...shared} />
        <PaidAfterCloseQueue queue={queues.paidAfterClose} {...shared} />
        <UnattributedRefundsQueue queue={queues.unattributedRefunds} {...shared} />
        <FailedRefundsQueue queue={queues.failedRefunds} {...shared} />
      </div>
    </ShopNotice>
  );
}

/**
 * Cancelled seats still holding money a person must settle: owed back, or a refund-or-keep
 * decision, each with who cancelled and the true reason.
 */
export function OwedCancellationRefundsQueue({
  queue,
  timeZone,
  locale,
  t,
}: QueueProps<OwedCancellationRefund>) {
  if (queue.length === 0) return null;
  return (
    <section aria-label={t("orders.index.owedCancellationRefunds.sectionLabel")}>
      <p className="font-medium">
        {t("orders.index.owedCancellationRefunds.heading", { count: queue.length })}
      </p>
      <ul className={NOTICE_ROWS}>
        {queue.map((owed) => (
          <li key={owed.bookingId}>
            <span className="font-medium">{owed.diverName}</span>
            {FACT_SEPARATOR}
            {owed.tripTitle}
            {FACT_SEPARATOR}
            <span className="font-semibold">
              {owedAfterCancelIsADecision(owed.reason)
                ? t("orders.index.owedCancellationRefunds.decide")
                : t("orders.index.owedCancellationRefunds.owed")}
            </span>
            <span className="text-muted">
              {FACT_SEPARATOR}
              {joinFacts([
                owed.amountCents === null
                  ? t("orders.index.owedRefunds.unrecordedAmount")
                  : formatMoneyCents(owed.amountCents, owed.currency, locale),
                formatShortDate(owed.tripStartsAt, locale, timeZone),
                t("orders.index.owedCancellationRefunds.by", { by: owed.cancelledBy }),
                t("orders.index.owedCancellationRefunds.reason", { reason: owed.reason }),
              ])}
            </span>
            <div className="mt-2 flex flex-wrap gap-2">
              <form
                action={
                  owed.byCard ? refundOwedCancellationAction : markOwedCancellationReturnedAction
                }
              >
                <input type="hidden" name="id" value={owed.bookingId} />
                <SubmitButton
                  pendingLabel={t("orders.index.owedCancellationRefunds.refunding")}
                  className={buttonClass({ variant: "secondary" })}
                >
                  {owed.byCard
                    ? t("orders.index.owedCancellationRefunds.refundByCard")
                    : t("orders.index.owedCancellationRefunds.markRefunded")}
                </SubmitButton>
              </form>
              <form action={keepCancelledSeatMoneyAction}>
                <input type="hidden" name="id" value={owed.bookingId} />
                <SubmitButton
                  pendingLabel={t("orders.index.owedCancellationRefunds.keep")}
                  className={buttonClass({ variant: "ghost" })}
                >
                  {t("orders.index.owedCancellationRefunds.keep")}
                </SubmitButton>
              </form>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Stripe's failure code in plain words; a missing code reads as Stripe giving none. */
function failureReasonKey(reason: string | null) {
  return `orders.index.failedRefunds.reason.${refundFailureReasonOf(reason) ?? "unknown"}` as const;
}

type QueueProps<Row> = {
  queue: Row[];
  shopSlug: string;
  timeZone: string;
  locale: string;
  t: StaffTranslator;
};

/** Cancellation refunds the shop still owes a diver. */
export function OwedRefundsQueue({
  queue,
  shopSlug,
  timeZone,
  locale,
  t,
}: QueueProps<OwedShopCancellationRefund>) {
  if (queue.length === 0) return null;
  return (
    <section aria-label={t("orders.index.owedRefunds.sectionLabel")}>
      <p className="font-medium">
        {t("orders.index.owedRefunds.heading", { count: queue.length })}
      </p>
      <ul className={NOTICE_ROWS}>
        {queue.map((owed) => (
          // Keep this as running text: separators stay with the preceding
          // fact on phone wraps, and “Open trip” stays inline (K-569).
          <li key={owed.bookingId}>
            <span className="font-medium">{owed.diverName}</span>
            {FACT_SEPARATOR}
            {owed.tripTitle}
            <span className="text-muted">
              {FACT_SEPARATOR}
              {joinFacts([
                // A counter mark often records no amount. Saying so beats printing a confident 0.00
                // the shop would have to distrust.
                owed.amountCents === null
                  ? t("orders.index.owedRefunds.unrecordedAmount")
                  : formatMoneyCents(owed.amountCents, owed.currency, locale),
                owed.depositOnly && t("orders.index.owedRefunds.depositOnly"),
                formatShortDate(owed.tripStartsAt, locale, timeZone),
              ])}
            </span>{" "}
            <span className={OPEN_TRIP_LINE}>
              <Link href={`/shop/${shopSlug}/trips/${owed.tripId}`} className={OPEN_TRIP_LINK}>
                {t("orders.index.owedRefunds.openTrip")}
              </Link>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Card payments that arrive after checkout closes, each with its refund. */
export function PaidAfterCloseQueue({
  queue,
  shopSlug,
  timeZone,
  locale,
  t,
}: QueueProps<PaidAfterCloseCheckout>) {
  if (queue.length === 0) return null;
  return (
    <section aria-label={t("orders.index.paidAfterClose.sectionLabel")}>
      <p className="font-medium">
        {t("orders.index.paidAfterClose.heading", { count: queue.length })}
      </p>
      <ul className={NOTICE_ROWS}>
        {queue.map((owed) => (
          <li key={owed.checkoutId}>
            <span className="font-medium">{owed.diverNames.join(", ")}</span>
            {FACT_SEPARATOR}
            {owed.tripTitle}
            <span className="text-muted">
              {FACT_SEPARATOR}
              {joinFacts([
                formatMoneyCents(owed.amountCents, owed.currency, locale),
                formatShortDate(owed.tripStartsAt, locale, timeZone),
              ])}
            </span>{" "}
            <span className={OPEN_TRIP_LINE}>
              <Link href={`/shop/${shopSlug}/trips/${owed.tripId}`} className={OPEN_TRIP_LINK}>
                {t("orders.index.paidAfterClose.openTrip")}
              </Link>
            </span>
            <form action={refundPaidAfterCloseAction} className="mt-2">
              <input type="hidden" name="checkoutId" value={owed.checkoutId} />
              <SubmitButton
                pendingLabel={t("orders.index.paidAfterClose.refunding")}
                className={buttonClass({ variant: "secondary" })}
              >
                {t("orders.index.paidAfterClose.refund")}
              </SubmitButton>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Refunds Stripe reports failed or canceled after DiveDay counted them; the
 * money is still owed to the diver. Omit the queue when empty.
 */
export function FailedRefundsQueue({
  queue,
  shopSlug,
  timeZone,
  locale,
  t,
}: QueueProps<FailedRefund>) {
  if (queue.length === 0) return null;
  return (
    <section aria-label={t("orders.index.failedRefunds.sectionLabel")}>
      <p className="font-medium">
        {t("orders.index.failedRefunds.heading", { count: queue.length })}
      </p>
      <ul className={NOTICE_ROWS}>
        {queue.map((owed) => (
          <li key={owed.id}>
            <span className="font-medium">{owed.diverNames.join(", ")}</span>
            {owed.tripTitle ? (
              <>
                {FACT_SEPARATOR}
                {owed.tripTitle}
              </>
            ) : null}
            <span className="text-muted">
              {FACT_SEPARATOR}
              {joinFacts([
                formatMoneyCents(owed.amountCents, owed.currency, locale),
                formatShortDate(owed.failedAt, locale, timeZone),
                t(failureReasonKey(owed.failureReason)),
              ])}
            </span>{" "}
            {owed.orderId ? (
              <span className={OPEN_TRIP_LINE}>
                <Link href={`/shop/${shopSlug}/orders/${owed.orderId}`} className={OPEN_TRIP_LINK}>
                  {t("orders.index.failedRefunds.openOrder")}
                </Link>
              </span>
            ) : owed.tripId ? (
              <span className={OPEN_TRIP_LINE}>
                <Link href={`/shop/${shopSlug}/trips/${owed.tripId}`} className={OPEN_TRIP_LINK}>
                  {t("orders.index.failedRefunds.openTrip")}
                </Link>
              </span>
            ) : null}
            {owed.orderId ? (
              <form action={refundFailedRefundAgainAction} className="mt-2">
                <input type="hidden" name="id" value={owed.id} />
                <SubmitButton
                  pendingLabel={t("orders.index.failedRefunds.refundingAgain")}
                  className={buttonClass({ variant: "secondary" })}
                >
                  {t("orders.index.failedRefunds.refundAgain")}
                </SubmitButton>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A dashboard refund on a party checkout identifies an amount, not a seat. Omit the queue when none
 * is waiting.
 */
export function UnattributedRefundsQueue({
  queue,
  shopSlug,
  timeZone,
  locale,
  t,
}: QueueProps<UnattributedRefund>) {
  if (queue.length === 0) return null;
  return (
    <section aria-label={t("orders.index.unattributedRefunds.sectionLabel")}>
      <p className="font-medium">
        {t("orders.index.unattributedRefunds.heading", { count: queue.length })}
      </p>
      <ul className={NOTICE_ROWS}>
        {queue.map((held) => (
          <li key={held.intentId}>
            {held.tripTitle ? <span className="font-medium">{held.tripTitle}</span> : null}
            <span className="text-muted">
              {held.tripTitle ? FACT_SEPARATOR : null}
              {joinFacts([
                formatMoneyCents(held.amountCents, held.currency, locale),
                formatShortDate(held.refundedAt, locale, timeZone),
              ])}
            </span>{" "}
            <span className={OPEN_TRIP_LINE}>
              <Link href={`/shop/${shopSlug}/trips/${held.tripId}`} className={OPEN_TRIP_LINK}>
                {t("orders.index.unattributedRefunds.openTrip")}
              </Link>
            </span>
            <div className="mt-2 flex flex-wrap gap-2">
              {held.seats.map((seat) => (
                <form key={seat.bookingId} action={matchStripeRefundAction}>
                  <input type="hidden" name="intentId" value={held.intentId} />
                  <input type="hidden" name="bookingId" value={seat.bookingId} />
                  <SubmitButton
                    pendingLabel={t("orders.index.unattributedRefunds.matching")}
                    className={buttonClass({ variant: "secondary" })}
                  >
                    {t("orders.index.unattributedRefunds.seat", {
                      diver: seat.diverName,
                      held: formatMoneyCents(seat.heldCents, held.currency, locale),
                    })}
                  </SubmitButton>
                </form>
              ))}
              {held.cancelledSeats.map((seat) => (
                <form key={seat.holdId} action={matchStripeRefundAction}>
                  <input type="hidden" name="intentId" value={held.intentId} />
                  <input type="hidden" name="holdId" value={seat.holdId} />
                  <SubmitButton
                    pendingLabel={t("orders.index.unattributedRefunds.matching")}
                    className={buttonClass({ variant: "secondary" })}
                  >
                    {t("orders.index.unattributedRefunds.cancelledSeat", {
                      diver: seat.diverName,
                      held: formatMoneyCents(seat.heldCents, held.currency, locale),
                    })}
                  </SubmitButton>
                </form>
              ))}
              {held.cameBackCents > 0 ? (
                <form action={matchStripeRefundAction}>
                  <input type="hidden" name="intentId" value={held.intentId} />
                  <input type="hidden" name="failedRefund" value="yes" />
                  <SubmitButton
                    pendingLabel={t("orders.index.unattributedRefunds.matching")}
                    className={buttonClass({ variant: "secondary" })}
                  >
                    {t("orders.index.unattributedRefunds.failedRefund", {
                      amount: formatMoneyCents(held.cameBackCents, held.currency, locale),
                    })}
                  </SubmitButton>
                </form>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
