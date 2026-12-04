"use client";

import { useTranslations } from "next-intl";
import { FIGURE_INLINE_CLASS } from "@/components/ui/typography";
import type { NonDiverParticipantType } from "@/lib/bookings/participant-types";
import type { DeskPayment } from "@/lib/money/desk-payment";
import type { ShopCurrency } from "@/lib/money/money";
import { formatMoneyScanned, formatShortDate } from "@/lib/time/format";

/**
 * Seats in the party that are not a diver's (ADR 20261007-participant-types):
 * a snorkeler's or a rider's, at that seat's own price and deposit, each already
 * resolved by the caller through `seatCheckoutCharge`.
 */
export type MoneyBlockSeatLine = {
  type: NonDiverParticipantType;
  fareCents: number;
  /** The per-seat deposit, or null when this seat pays its whole fare now. */
  depositCents: number | null;
  count: number;
};

/**
 * **The money, resolved once, directly above the pay button.**
 *
 * ADR 20260827-the-divers-thread, decision 2: "the money resolves in one total
 * block ... fare × party, gear, fee, tax, deposit split, one 'due now' figure."
 * Before this the booking card said the price five different ways — a card
 * description under the heading, a party total, a running checkout total, a
 * third-party fee line and a tax line, all `text-sm` siblings the diver had to
 * assemble — while the hero shouted a sixth figure a whole page above. This
 * component is the one place the arithmetic is *shown*, and the invariant it
 * exists to hold is that it renders **exactly one figure at or above
 * `text-lg`**: the total the diver is about to commit to. Everything else is a
 * supporting line at `text-sm`.
 *
 * It computes nothing the checkout does not: the caller hands it per-diver
 * amounts already resolved by `src/lib/training/courses.ts` and `src/lib/money/deposits.ts`,
 * and this file only multiplies by the party and lays the rows out. That is
 * deliberate — a second implementation of the fare arithmetic living in a
 * render is exactly how a quoted total and a charged one drift apart.
 *
 * Three silences are as load-bearing as the figure, and each is pinned in
 * `MoneyBlock.test.tsx`:
 *
 * - `dueNow: "none"` — an unpriced departure — renders **nothing at all**. Not
 *   a zero, not an empty shell: a trip with no price has no money story, and a
 *   "$0.00" under a Book button reads as a bug or as a promise.
 * - A line whose amount is absent does not render as a zero row (`gearCents:
 *   0`, `courseFeeCents: null`, `eLearningFeeCents: null`, `passThroughFeeLine:
 *   null`).
 * - **The deposit split exists only in checkout mode.** A book-now-pay-later
 *   seat never renders a deposit line, because nothing is being taken now and
 *   splitting a payment nobody is making invents a transaction.
 */
export type MoneyBlockDueNow = "checkout" | "at_shop" | "none";

/** "Pay by card or cash when you arrive." under "Due at the shop", by the shop's code. */
const DESK_PAYMENT_BOOKING_KEYS = {
  card: "money.deskPayment.card",
  cash: "money.deskPayment.cash",
  card_and_cash: "money.deskPayment.card_and_cash",
} as const satisfies Record<DeskPayment, string>;

/** What the money block states, assembled by the booking form. */
export type MoneyBlockContext = {
  /** The per-diver fare the checkout charges (`perDiverBookingPriceCents`). */
  fareCents: number;
  partySize: number;
  /** Rental gear for the whole party, already summed. `0` hides the line. */
  gearCents: number;
  /**
   * A course session's two priced halves, per diver, from `courseCharges`.
   * When either is present they *replace* the plain fare line rather than
   * sitting beside it — the fare on a course session **is** their sum
   * (`perDiverBookingPriceCents`), so rendering both would show the same money
   * twice and read as a total nearly double what the card is charged.
   */
  courseFeeCents: number | null;
  eLearningFeeCents: number | null;
  /**
   * The shop's third-party charge as words, already composed from
   * `parsePassThroughFee` by the caller. `null` hides the line — and a caller
   * with no fee to state passes `0` for its total.
   */
  passThroughFeeLine: string | null;
  passThroughTotalCents: number;
  /** `"checkout"` states that Stripe adds tax on top; `"none"` says nothing. */
  taxLine: "checkout" | "none";
  dueNow: MoneyBlockDueNow;
  /**
   * How the shop takes money at the desk, said under "Due at the shop"
   * (fifth-loop ideas, item 21). Read only in `"at_shop"` mode; null or
   * absent says nothing.
   */
  deskPayment?: DeskPayment | null;
  /**
   * The per-diver deposit, when the departure takes one. Read only in
   * `"checkout"` mode; `null` charges the full fare now.
   */
  depositCents: number | null;
  /** When the remainder is owed — the departure's own day. Null with no deposit. */
  balanceDueAt: Date | null;
  currency: ShopCurrency;
  locale: string;
  /** The shop's zone: a date rendered without one reads in the host's (UTC). */
  timeZone: string;
  /**
   * Snorkelers and riders in the party, one line per kind. `partySize` then
   * counts the divers alone, and a party of no divers drops the diver line
   * rather than showing "× 0 divers".
   */
  otherSeats?: ReadonlyArray<MoneyBlockSeatLine>;
};

export function MoneyBlock({
  context,
  className = "",
  summary,
}: {
  context: MoneyBlockContext;
  className?: string;
  summary?: { people: number; when: string };
}) {
  const {
    fareCents,
    partySize,
    gearCents,
    courseFeeCents,
    eLearningFeeCents,
    passThroughFeeLine,
    passThroughTotalCents,
    taxLine,
    dueNow,
    deskPayment = null,
    depositCents,
    balanceDueAt,
    currency,
    locale,
    timeZone,
    otherSeats = [],
  } = context;
  const t = useTranslations("booking");
  const money = (cents: number) => formatMoneyScanned(cents, currency, locale);
  if (dueNow === "none") return null;

  // The deposit is a checkout mechanism. In `at_shop` mode nothing is charged
  // now, so there is no "now" for a deposit to be due at.
  const deposit = dueNow === "checkout" ? depositCents : null;
  const extrasCents = gearCents + passThroughTotalCents;
  const seats = otherSeats.filter((seat) => seat.count > 0);
  // Each seat pays its deposit now when it has one, else its whole fare.
  const seatNowCents = (fare: number, seatDeposit: number | null) =>
    dueNow === "checkout" && seatDeposit !== null ? seatDeposit : fare;
  const otherTotalCents = seats.reduce((sum, seat) => sum + seat.fareCents * seat.count, 0);
  const otherNowCents = seats.reduce(
    (sum, seat) => sum + seatNowCents(seat.fareCents, seat.depositCents) * seat.count,
    0,
  );
  const dueNowCents =
    (deposit === null ? fareCents : deposit) * partySize + otherNowCents + extrasCents;
  const balanceCents =
    (deposit === null ? 0 : (fareCents - deposit) * partySize) + (otherTotalCents - otherNowCents);
  const anyDeposit = deposit !== null || otherNowCents < otherTotalCents;
  const courseLines = courseFeeCents !== null || eLearningFeeCents !== null;
  // One diver and nothing else to add: the line would say the pay line's
  // figure twice ("$95 × 1 diver $95", then "Due at the shop $95"). The pay
  // line states it once (visual review 2026-10-24, B20).
  const onlyAddend =
    partySize <= 1 &&
    seats.length === 0 &&
    gearCents === 0 &&
    !passThroughFeeLine &&
    taxLine !== "checkout" &&
    deposit === null;
  const showDiverLine = (partySize > 0 || seats.length === 0) && !onlyAddend;
  const hasAddends =
    courseLines ||
    showDiverLine ||
    seats.length > 0 ||
    gearCents > 0 ||
    Boolean(passThroughFeeLine) ||
    taxLine === "checkout";

  return (
    <dl className={`flex flex-col gap-2 ${className}`.trim()}>
      {courseLines ? (
        <>
          {courseFeeCents !== null ? (
            <Line label={t("money.courseFee")} value={money(courseFeeCents * partySize)} />
          ) : null}
          {eLearningFeeCents !== null ? (
            <Line
              label={t("money.eLearning")}
              note={t("money.eLearningNote")}
              value={money(eLearningFeeCents * partySize)}
            />
          ) : null}
        </>
      ) : showDiverLine ? (
        <Line
          label={t("money.fare", { price: money(fareCents), count: partySize })}
          value={money(fareCents * partySize)}
        />
      ) : null}
      {seats.map((seat) => (
        <Line
          key={seat.type}
          label={
            seat.type === "snorkeler"
              ? t("money.snorkelerFare", { price: money(seat.fareCents), count: seat.count })
              : t("money.riderFare", { price: money(seat.fareCents), count: seat.count })
          }
          value={money(seat.fareCents * seat.count)}
        />
      ))}
      {gearCents > 0 ? <Line label={t("money.gear")} value={money(gearCents)} /> : null}
      {passThroughFeeLine ? (
        <Line label={passThroughFeeLine} value={money(passThroughTotalCents)} />
      ) : null}
      {taxLine === "checkout" ? (
        <Line label={t("money.tax")} value={t("money.taxAtCheckout")} />
      ) : null}
      {/* The one figure this block exists to state, in the hero's formatter
          and its addends' (visual review 2026-10-24, B20): the page wore
          "$95" and "$95.00" for one price. `formatMoneyScanned` drops the
          minor units only when there are none, so a $62.50 line still reads
          exactly and the column still sums by eye.

          `mt-2 … pt-4`: with the list's `gap-2` that is 16px over this rule
          and 16px under it, the air the caller's own rule leaves above the
          first line (`border-t pt-4`), so the last line sits midway between
          the two hairlines rather than 4px low. */}
      <div
        className={`flex items-baseline justify-between gap-4 ${hasAddends ? "mt-2 border-t border-border pt-4" : ""}`}
      >
        <dt className={summary ? "sr-only" : "text-sm font-medium"}>
          {dueNow === "checkout" ? t("money.dueNow") : t("money.dueAtShop")}
        </dt>
        <dd className={summary ? "text-base font-medium" : FIGURE_INLINE_CLASS}>
          {summary ? (
            <span
              role="status"
              aria-label={t("money.summaryLabel")}
              aria-live="polite"
              aria-atomic="true"
            >
              {t.rich(dueNow === "checkout" ? "money.summaryCheckout" : "money.summaryAtShop", {
                count: summary.people,
                when: summary.when,
                total: money(dueNowCents),
                amount: (chunks) => <span className={FIGURE_INLINE_CLASS}>{chunks}</span>,
              })}
            </span>
          ) : (
            money(dueNowCents)
          )}
        </dd>
      </div>
      {/* A `<dd>` in its own group: a `<dl>`'s groups hold only `<dt>`/`<dd>`, and
          the sentence describes the figure above it (axe `definition-list`). */}
      {dueNow === "at_shop" && deskPayment ? (
        <div>
          <dd className="text-sm text-muted">{t(DESK_PAYMENT_BOOKING_KEYS[deskPayment])}</dd>
        </div>
      ) : null}
      {anyDeposit && balanceCents > 0 && balanceDueAt ? (
        <div className="text-sm text-muted tabular-nums">
          {t("money.balanceAtDock", {
            balance: money(balanceCents),
            when: formatShortDate(balanceDueAt, locale, timeZone),
          })}
          {/* The balance is paid on arrival too, so how the desk takes it
              follows it (dive-domain review N4 of layer r5-3). */}
          {deskPayment ? ` ${t(DESK_PAYMENT_BOOKING_KEYS[deskPayment])}` : null}
        </div>
      ) : null}
    </dl>
  );
}

/** One supporting row: what it is on the left, what it costs on the right. */
function Line({ label, note, value }: { label: string; note?: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-sm text-muted">
        {label}
        {note ? <span className="block text-xs">{note}</span> : null}
      </dt>
      <dd className="text-sm tabular-nums">{value}</dd>
    </div>
  );
}
