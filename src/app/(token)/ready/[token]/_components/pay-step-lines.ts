import { deskPaymentSentence } from "@/i18n/desk-payment-labels";
import type { DiverTranslator } from "@/i18n/messages";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { seatRentalItems } from "@/lib/bookings/participant-types";
import {
  chargedRentalKinds,
  nitroxAvailableOn,
  offeredRentableItems,
  quoteRentalFit,
  type RentableItemKind,
  type RentalFitField,
  type RentalPricing,
} from "@/lib/gear/rentals";
import { partyMoneyTerms } from "@/lib/money/deposits";
import type { DeskPayment } from "@/lib/money/desk-payment";
import type { PackageDiveGroup } from "@/lib/money/dive-packages";
import { toShopCurrency } from "@/lib/money/money";
import type { PaymentStanding } from "@/lib/money/payment-status";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { formatMoneyCents, joinFacts } from "@/lib/time/format";

/** What the Pay step needs from the booking's receipt. */
type Receipt = {
  tripCredit?: { amountCents: number; balanceCents: number | null };
  amountCents: number | null;
  currency: string;
  isDeposit: boolean;
  balanceDueCents: number;
  balancePayableHere: boolean;
} | null;

/**
 * The Pay step's two lines, composed for the readiness thread.
 *
 * `paidLine` is what the step says once it has settled: the figure, which is
 * the one thing the step's own word ("Paid") cannot carry. The receipt's
 * currency, not the shop's — a shop that switches currency next season must
 * not restate last season's charge (ADR 20260731-shop-currency).
 *
 * "N package dives left" rides on it: the one
 * number a diver who bought a package asks, said where the money already is.
 * The caller counts it as `countSpendableDives` does, so a lapsed or spent dive
 * is never offered, and a diver who holds none hears nothing about packages.
 *
 * **A package dive is one tank** (H-20261014-package-dive-is-a). When this
 * booking spent some, the line says how many of what the diver held, and that
 * it is one per tank, so a two-tank boat using two is never a surprise.
 */
export function payStepLines(
  t: DiverTranslator,
  money: (cents: number, currency: string) => string,
  receipt: Receipt,
  packageDives: { left: number; usedHere: number },
  /** How the shop takes the balance at the desk, said after it (dive-domain review N4 of layer r5-3). */
  deskPayment: DeskPayment | null = null,
): { paidLine: string; depositBalanceLine: string | null } {
  const paid = receipt?.tripCredit
    ? receipt.tripCredit.balanceCents === null
      ? t("ready.tripCreditAppliedOnly", {
          amount: money(receipt.tripCredit.amountCents, receipt.currency),
        })
      : t("ready.tripCreditApplied", {
          amount: money(receipt.tripCredit.amountCents, receipt.currency),
          balance: money(receipt.tripCredit.balanceCents, receipt.currency),
        })
    : receipt && receipt.amountCents !== null
      ? money(receipt.amountCents, receipt.currency)
      : t("ready.checklistDetail.payment_done");
  return {
    paidLine:
      packageDives.usedHere > 0
        ? t("ready.packageDivesUsed", {
            line: paid,
            used: packageDives.usedHere,
            left: packageDives.left,
          })
        : packageDives.left > 0
          ? t("ready.packageDivesLeft", { line: paid, count: packageDives.left })
          : paid,
    depositBalanceLine:
      receipt?.isDeposit && receipt.balanceDueCents > 0
        ? depositBalanceLine(t, money(receipt.balanceDueCents, receipt.currency), {
            payableHere: receipt.balancePayableHere,
            deskPayment,
          })
        : null,
  };
}

function depositBalanceLine(
  t: DiverTranslator,
  balance: string,
  how: { payableHere: boolean; deskPayment: DeskPayment | null },
): string {
  if (how.payableHere) return t("booking.paymentDepositBalancePayable", { balance });
  return [t("booking.paymentDepositBalance", { balance }), deskPaymentSentence(t, how.deskPayment)]
    .filter(Boolean)
    .join(" ");
}

/** Whether the Pay step asks for money here: the diver can pay, and the step's item is owed. */
export function payStepIsPayable(canPay: boolean, code: string | undefined): boolean {
  return canPay && code === "payment_due";
}

/**
 * **The optional breakdown under the compact balance**: the
 * dives a diver holds, one row per cover and end date, soonest to end first
 * (`packageDiveGroups`), so a diver holding a lapsing fun-dive pack and an
 * open-ended pack can tell which one their next trip spends.
 *
 * The compact "N package dives left" stays the line; this sits behind a disclosure and only when it
 * adds something:
 * two kinds of dive to tell apart, or an end date the line does not say.
 * Each row names its own cover, so no total reads as covering a course, and
 * nothing here speaks of seats: a dive pays for a tank, it does not hold one.
 */
export function packageDiveBreakdown(
  t: DiverTranslator,
  locale: string,
  groups: readonly PackageDiveGroup[],
): { summary: string; rows: string[]; note: string } | null {
  if (groups.length === 0) return null;
  if (groups.length === 1 && groups[0]?.useBy === null) return null;
  return {
    summary: t("ready.packageBreakdownSummary"),
    rows: groups.map((group) =>
      joinFacts([
        t("packages.dives", { count: group.count }),
        group.scope === "all" ? t("packages.scopeAll") : t("packages.scopeFunDives"),
        group.useBy
          ? t("packages.useBy", { date: formatCalendarDate(group.useBy, locale) })
          : t("packages.noExpiry"),
      ]),
    ),
    note: t("ready.packageBreakdownNote"),
  };
}

export type AtShopAsk = {
  t: DiverTranslator;
  locale: string;
  currency: string;
  trip:
    | (Parameters<typeof partyMoneyTerms>[0] & { course: Parameters<typeof partyMoneyTerms>[1] })
    | null
    | undefined;
  partySeats: readonly {
    claimed: boolean;
    participantType: ParticipantType;
    paymentStatus?: PaymentStanding | null;
    seatHeld?: boolean;
    differentDeparture?: boolean;
  }[];
};

type MoneyAsk = AtShopAsk & {
  data: {
    owesAtShop: boolean;
    paymentsAtShop?: boolean;
    participantType: ParticipantType;
    shop: { deskPayment: DeskPayment | null };
  };
};

type RentalAsk = AtShopAsk & {
  data: {
    owesAtShop: boolean;
    participantType: ParticipantType;
    rentalFit: (Partial<Record<RentalFitField, boolean>> & { fitStatedAt: Date | null }) | null;
    wantsNitrox: boolean;
    shop: { rentalItems: string[]; rentalPricing: RentalPricing };
    trip: {
      plannedDives: number;
      course: { includedRentalKinds: RentableItemKind[]; nitroxCompatible: boolean } | null;
    };
  };
};

/**
 * **What is owed at the shop, said once**. A
 * pay-at-shop booking named no amount on the page the diver keeps, while
 * every unclaimed party seat stays with the lead "exactly as booked". The
 * same sentence as the lead's confirmation: "3 seats: $285.00, due at the
 * shop". `types` is the lead's own seat first, then each seat still theirs; a
 * claimed seat is its claimant's, on their own page. Null when nothing is
 * owed at the shop.
 */
export function atShopMoneyLine({ t, locale, currency, data, trip, partySeats }: MoneyAsk) {
  if (!trip || (!data.owesAtShop && !data.paymentsAtShop)) return null;
  const ownGuests = partySeats.filter(
    (seat) => !seat.claimed && seat.seatHeld !== false && !seat.differentDeparture,
  );
  const partialPayment = ownGuests.some(
    (seat) =>
      seat.paymentStatus === "deposit_paid" ||
      seat.paymentStatus === "extras_paid" ||
      seat.paymentStatus === "partly_refunded",
  );
  const types = [
    ...(data.owesAtShop ? [data.participantType] : []),
    ...ownGuests
      .filter(
        (seat) =>
          seat.paymentStatus == null ||
          seat.paymentStatus === "unpaid" ||
          seat.paymentStatus === "refunded",
      )
      .map((seat) => seat.participantType),
  ];
  if (types.length === 0) return partialPayment ? t("ready.partyPaymentsCheck") : null;
  const terms = partyMoneyTerms(trip, trip.course, types, false);
  if (terms?.due !== "at_shop") return null;
  const amount = formatMoneyCents(terms.amountCents, toShopCurrency(currency), locale);
  const line = !data.owesAtShop
    ? t("ready.partyGuestsAtShop", { count: terms.seats, amount })
    : terms.seats > 1
      ? t("notifications.bookingConfirmation.moneyPartyAtShop", { seats: terms.seats, amount })
      : t("notifications.bookingConfirmation.moneyAtShop", { amount });
  // The figure drops when a seat is claimed; say why, so the lead does not
  // read it as a discount (dive-domain review N5 of layer r4-1).
  const claimed = partySeats.filter((seat) => seat.claimed).length;
  // Then how the desk takes it, when the shop has said.
  return [
    line,
    claimed > 0 ? t("ready.partyClaimedSeatsPayOwn", { count: claimed }) : null,
    partialPayment ? t("ready.partyPaymentsCheck") : null,
    deskPaymentSentence(t, data.shop.deskPayment),
  ]
    .filter(Boolean)
    .join(" ");
}

/** The lead’s stated gear, never guessed or multiplied across their party. */
export function atShopRentalLines({ t, locale, currency, data, trip, partySeats }: RentalAsk) {
  if (!data.owesAtShop || !trip || !data.rentalFit?.fitStatedAt) return [];
  const included = data.trip.course?.includedRentalKinds ?? [];
  const catalog = seatRentalItems(data.participantType, data.shop.rentalItems);
  const offered = offeredRentableItems(catalog, included).filter(
    (item) => !included.includes(item.kind),
  );
  const wantsNitrox = data.wantsNitrox && nitroxAvailableOn(catalog, data.trip.course);
  const quote = quoteRentalFit(data.shop.rentalPricing, {
    rentedKinds: chargedRentalKinds(
      offered.filter((item) => data.rentalFit?.[item.field] === true).map((item) => item.kind),
      included,
    ),
    offeredKinds: offered.map((item) => item.kind),
    wantsNitrox,
    plannedDives: data.trip.plannedDives,
  });
  const hasUnpriced =
    quote.unpricedKinds.length > 0 || (wantsNitrox && data.shop.rentalPricing.nitroxCents === null);
  if (quote.subtotalCents <= 0) return hasUnpriced ? [t("ready.rentalEstimateUnpricedOnly")] : [];
  const types = [
    data.participantType,
    ...partySeats.filter((seat) => !seat.claimed).map((seat) => seat.participantType),
  ];
  const terms = partyMoneyTerms(trip, trip.course, types, false);
  if (terms?.due !== "at_shop") return [];
  const money = (cents: number) => formatMoneyCents(cents, toShopCurrency(currency), locale);
  return [
    t("ready.estimatedOwnRental", { amount: money(quote.subtotalCents) }),
    t("ready.estimatedAtShopTotal", { amount: money(terms.amountCents + quote.subtotalCents) }),
    ...(partySeats.some((seat) => !seat.claimed) ? [t("ready.rentalEstimateOwnOnly")] : []),
    ...(hasUnpriced ? [t("ready.rentalEstimateUnpriced")] : []),
  ];
}
