"use server";

import { z } from "zod";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import { markPartyPaid, previewPartyPayment } from "@/features/money/payment-marks";
import { formValue, readForm, text } from "@/features/platform/form-parse";
import { type ActionContext, arrive, defineAction, land } from "@/features/platform/server-action";
import { readManualPaymentMark } from "@/lib/money/payment-marks";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { requireRosterBooking } from "./roster-booking";
import { tripBound, tripPage } from "./trip-config";

/** A field read as its first value turned to a string, or `null` when absent. */
function sentText() {
  return formValue().transform((value) => (value === null ? null : String(value)));
}

const partyPaymentForm = z.object({ bookingId: text(), amount: sentText(), method: sentText() });
const partyPaidForm = z.object({ expectedOwed: text() });

/**
 * What the party-payment form says, read once for the preview and the confirm.
 * The amount is read the way the Paid mark reads it, but a
 * blank one is refused: a party mark with no money would be the write-off
 * (`markNeedsWriteOffRight`), which this never does.
 */
async function readPartyPaymentForm(ctx: ActionContext, tripId: string) {
  const back = tripPage(ctx, tripId);
  const form = readForm(partyPaymentForm, ctx.form);
  const { bookingId } = form;
  const { db, session: s } = ctx;
  await requireRosterBooking(db, {
    shopId: s.user.shopId,
    tripId,
    bookingId,
    back: noticeUrl(back, "invalid"),
  });
  const currency = await getShopCurrency(db, s.user.shopId);
  const mark = readManualPaymentMark("paid", form.amount, form.method, currency);
  if (mark.kind === "invalid" || mark.kind === "no_money" || mark.kind === "not_money") {
    const code =
      mark.kind === "invalid" && mark.field === "method" ? "payment-method" : "payment-amount";
    arrive(land(back, code, { extra: { bid: bookingId } }));
  }
  return { back, bookingId, db, s, currency, mark };
}

/** Where a refused party payment goes back, with the reason in the notice. */
function partyRefusal(
  back: string,
  bookingId: string,
  kind: "over" | "nothing_owed" | "refused" | "not_found" | "changed",
) {
  const code =
    kind === "over"
      ? "party-over"
      : kind === "nothing_owed"
        ? "party-nothing-owed"
        : kind === "refused"
          ? "payment-online"
          : kind === "changed"
            ? "party-changed"
            : "invalid";
  return land(back, code, { extra: { bid: bookingId } });
}

/**
 * **Step one of "Mark the party paid"**: work out how the
 * payment would divide and send the staffer back to the roster to read it.
 * Nothing is written. The split shown is the server's own, and the confirm
 * below works it out again from the database rather than trusting this one.
 */
export const previewPartyPaymentAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const { back, bookingId, db, s, mark } = await readPartyPaymentForm(ctx, tripId);
    if (mark.kind !== "money") return land(back);
    const preview = await previewPartyPayment(db, {
      shopId: s.user.shopId,
      tripId,
      leadBookingId: bookingId,
      amountCents: mark.amountCents,
    });
    if (preview.kind !== "split") return partyRefusal(back, bookingId, preview.kind);
    return land(back, "party-preview", {
      extra: {
        bid: bookingId,
        partyLead: bookingId,
        partyAmount: String(mark.amountCents),
        partyMethod: mark.method,
      },
    });
  },
});

/**
 * **Step two: take the payment**. One transaction pays the lead's
 * seat and each seat of the party in turn, each its balance owed first and
 * never more; no seat is written off, so recording money is all the right it
 * asks, the same as a single Paid mark. Each seat gets its own line in the
 * activity log (written with the payment), and the amount and method ride on
 * its payment trail. The form carries the owed total the preview showed; if
 * the party owes something else by now, nothing is taken.
 */
export const markPartyPaidAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const { back, bookingId, db, s, currency, mark } = await readPartyPaymentForm(ctx, tripId);
    if (mark.kind !== "money") return land(back);
    // What the preview said the party owed. A form without it, or with junk,
    // cannot be matched against anything, so it is the same "preview again".
    const expected = readForm(partyPaidForm, ctx.form).expectedOwed;
    if (!/^\d{1,12}$/.test(expected)) return partyRefusal(back, bookingId, "changed");
    const result = await markPartyPaid(db, {
      expectedOwedCents: Number(expected),
      shopId: s.user.shopId,
      tripId,
      leadBookingId: bookingId,
      amountCents: mark.amountCents,
      method: mark.method,
      currency,
      recordedByPersonId: s.user.personId,
    });
    if (result.kind !== "split") return partyRefusal(back, bookingId, result.kind);
    return land(back, result.unspentCents > 0 ? "party-paid-short" : "party-paid", {
      extra: { bid: bookingId },
    });
  },
});
