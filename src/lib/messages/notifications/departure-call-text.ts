import type { ShopCancellationRefundOutcome } from "@/db/money/refunds";
import { diverTranslator } from "@/i18n/messages";
import { formatShortDate, formatTimeTz } from "@/lib/time/format";

// i18n-exempt-file: the terminal renderer for the texts a departure call
// sends, on the same footing as `./rescheduled-text.ts`: the senders decide
// who is told and hand over the facts; this words them in the diver's locale.

/** The calls a diver hears about on their phone, not only in their inbox (notifications-01). */
export type DepartureCall = "blowout" | "minimumNotMet" | "conditionsHold" | "going";

export type DepartureCallTextInput = {
  locale: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  timezone: string;
  /** Where the diver reads the rest: the trip, or the schedule for another day. */
  url: string;
  /**
   * A cancel only: what happened to the diver's money, so a diver with no email still learns it.
   * `none` when nothing was paid.
   */
  money?: DepartureCallMoney;
};

/** The money line on a cancel text: refunded, credit or package dives back, or the shop owes it. */
export type DepartureCallMoney = "refunded" | "returned" | "owed" | "none";

/** One short text: who, which departure, what happened, and the link. */
export function departureCallText(call: DepartureCall, input: DepartureCallTextInput): string {
  const t = diverTranslator(input.locale);
  return t(`notifications.sms.${call}`, {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
    date: formatShortDate(input.startsAt, input.locale, input.timezone),
    time: formatTimeTz(input.startsAt, input.locale, input.timezone),
    url: input.url,
    money: input.money ?? "none",
  });
}

/** What the cancel text says about the diver's money, from what the cascade did with it. */
export function departureCallMoney(refund: ShopCancellationRefundOutcome): DepartureCallMoney {
  switch (refund.status) {
    case "refunded":
    case "already_refunded":
    case "in_progress":
      return "refunded";
    case "credit_returned":
    case "dive_returned":
      return "returned";
    case "unpaid":
      return "none";
    default:
      return "owed";
  }
}
