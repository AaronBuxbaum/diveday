"use server";

import { z } from "zod";
import { canPersonRefund } from "@/db/accounts/authz";
import { recordShopActivity } from "@/db/day/shop-activity";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import type { PaymentStatus } from "@/db/schema";
import { paymentMarkFactsForTrip } from "@/features/money/payment-marks";
import { formValue, text } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import {
  addsToHeldMoney,
  heldAfterDepositReceipt,
  heldAfterMark,
  markNeedsWriteOffRight,
  readExternalRefundAmount,
  readPaymentMarkForm,
} from "@/lib/money/payment-marks";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { requireRosterBooking } from "./roster-booking";
import { tripBound, tripPage } from "./trip-config";

const paymentStatusSchema = z.enum(["unpaid", "deposit_paid", "paid", "waived", "refunded"]);

/**
 * Whether a payment status *records* money or *decides about* it — a free seat
 * and a refund-without-a-refund are the write-off that `canRefund` gates
 * everywhere else.
 *
 * An exhaustive `Record`, not a `Set`: a sixth status added to the column would
 * silently fall outside a set and be treated as ordinary counter work, which is
 * the one direction this classification must never fail. Here it is a compile
 * error instead.
 */
const PAYMENT_STATUS_CLASS: Record<PaymentStatus, "record" | "write_off"> = {
  unpaid: "record",
  deposit_paid: "record",
  paid: "record",
  waived: "write_off",
  // Money went back out, so changing away from it is a decision about money
  // even though some is still held. Note it is absent from
  // `paymentStatusSchema` above on purpose: `partly_refunded` is only ever
  // reached by a recorded partial refund, never selected directly from the
  // roster select.
  partly_refunded: "write_off",
  refunded: "write_off",
};

function paymentStatusClass(status: PaymentStatus): "record" | "write_off" {
  return PAYMENT_STATUS_CLASS[status];
}

const markPaymentForm = z.object({ bookingId: text(), status: formValue() });

export const markPaymentAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: markPaymentForm,
  run: async (ctx, form, tripId) => {
    const back = tripPage(ctx, tripId);
    const { bookingId } = form;
    const status = paymentStatusSchema.safeParse(form.status);
    // **Recording money is crew work; deciding about money is not.** Counter cash
    // at the dock is exactly front-desk work, so `paid` and `deposit_paid` stay
    // open to every staff member. `waived` is a free seat and `refunded` marks a
    // booking refunded *without moving any money* — taking it out of
    // `COLLECTED_PAYMENT_STATUSES` and silently reducing the shop's reported
    // revenue for the month. Both are the write-off that `canRefund` gates
    // everywhere else, and this action accepted the whole enum from the form
    //
    // **The gate is on the transition, not the destination.** Asking only "is
    // this staffer entering a write-off" left the way *out* of one wide open:
    // `setBookingPayment` trusts its caller (only `setBookingPaymentIfNotFinal`
    // refuses to overwrite a final status), so a captain could take a booking the
    // owner had already refunded and mark it `paid` again. That is not a wording
    // problem — it raises reported revenue on money that was returned, wipes the
    // row's pointer at the real Stripe refund, and puts the seat back into
    // the owed-refund read (`src/db/platform/unfinished.ts`), whose own docstring calls a `paid` row on
    // a cancelled trip "the obvious way to get this wrong".
    const db = ctx.db;
    const s = ctx.session;
    await requireRosterBooking(db, s.user.shopId, tripId, bookingId, noticeUrl(back, "invalid"));
    const current = await getBookingPayment(db, s.user.shopId, bookingId);
    const version = ctx.form.get("paymentEntryId");
    if (version !== null && String(version) !== (current?.id ?? "")) {
      return land(back, "invalid", { extra: { bid: bookingId } });
    }
    // Checked before the gate: the control keeps a booking's *current* status
    // selectable, so a captain looking at a waived seat can submit `waived`
    // unchanged. Nothing is decided by a tap that changes nothing, and refusing
    // it would be a confusing refusal rather than a protection.
    //
    // Compared against the **raw** submitted value rather than the parsed one.
    // `paymentStatusSchema` deliberately omits `partly_refunded` — no dropdown
    // may move money — but the control still renders the booking's current
    // status as an option, so on a part-refunded seat the unchanged submit
    // failed to parse, missed this branch, and dead-ended at `?notice=invalid`:
    // an unexplained refusal on a money row for a tap that changed nothing
    const submitted = String(form.status ?? "");
    // Counter cash is still money the shop took in its own currency — stamping
    // this row `usd` by default told a Mexican shop's diver their balance was in
    // dollars. The amount is read in the same currency's major unit.
    const shopCurrency = await getShopCurrency(db, s.user.shopId);
    const currency = current?.currency ?? shopCurrency;
    // **The Paid mark says how much and how** (batch 6 item 1). A paid row with
    // no amount reached every revenue sum as $0, so cash taken at the dock never
    // showed on Reports. An amount that cannot be read is refused rather than
    // guessed, and a Paid mark with *no* money is the write-off below.
    // What a refusal below carries back, so the sheet reopens holding what the
    // staffer typed.
    const { mark, retry } = readPaymentMarkForm(ctx.form, submitted, currency);
    if (mark.kind === "invalid") {
      return land(back, mark.field === "method" ? "payment-method" : "payment-amount", {
        extra: {
          bid: bookingId,
          ...retry,
        },
      });
    }
    if (mark.kind === "money" && current && current.currency !== shopCurrency) {
      return land(back, "payment-currency", { extra: { bid: bookingId } });
    }
    // An unchanged status changes nothing unless it brings money the row does
    // not already hold: a staffer recording the cash on a seat already marked
    // paid is a real write, and a re-submit with the amount left blank is not
    // a request to wipe one.
    const incrementalReceipt =
      current && addsToHeldMoney(current) && (mark.kind === "money" || mark.kind === "no_money");
    if (incrementalReceipt && version === null)
      return land(back, "invalid", { extra: { bid: bookingId } });
    const held = incrementalReceipt
      ? heldAfterDepositReceipt(
          current,
          mark as Extract<typeof mark, { kind: "money" | "no_money" }>,
        )
      : heldAfterMark(current ?? null, submitted, mark);
    if (
      current?.status !== undefined &&
      current.status === submitted &&
      (mark.kind !== "money" ||
        (current.amountCents === held.amountCents && current.method === held.method))
    ) {
      return land(back, "payment", { extra: { bid: bookingId } });
    }
    // **A hand mark never touches a seat paid online** (security review, batch
    // 6). `setBookingPayment` writes the whole row, so any hand mark here nulled
    // `provider`/`providerRef` and the automatic refund lost the payment it
    // would reverse. Money that came through Stripe goes back through Stripe:
    // the seat's own refund, never this control.
    const externalOnlyMixed =
      current?.provider === "mixed" &&
      (!["paid", "deposit_paid", "partly_refunded"].includes(current.status) ||
        current.amountCents === current.manualHeldCents);
    const externalRefund =
      submitted === "refunded" &&
      (current?.manualHeldCents ?? 0) > 0 &&
      (current?.provider === null || current?.provider === "mixed");
    if (current?.provider && !incrementalReceipt && !externalOnlyMixed && !externalRefund) {
      return land(back, "payment-online", { extra: { bid: bookingId } });
    }
    if (incrementalReceipt && current.currency !== currency) {
      return land(back, "invalid", { extra: { bid: bookingId } });
    }
    const nextManualHeldCents =
      "manualHeldCents" in held && typeof held.manualHeldCents === "number"
        ? held.manualHeldCents
        : ["paid", "deposit_paid", "partly_refunded"].includes(submitted)
          ? (held.amountCents ?? 0)
          : 0;
    const reducesManualMoney = (current?.manualHeldCents ?? 0) > nextManualHeldCents;
    const clearsCapturedMark =
      submitted === "unpaid" &&
      current?.provider === null &&
      ["paid", "deposit_paid", "partly_refunded"].includes(current.status);
    const decidesAboutMoney =
      reducesManualMoney ||
      clearsCapturedMark ||
      (status.success && paymentStatusClass(status.data) === "write_off") ||
      (current?.status !== undefined && paymentStatusClass(current.status) === "write_off");
    // What the seat owes before this mark: Paid on less is the rest written off.
    const balanceOwedCents =
      (await paymentMarkFactsForTrip(db, s.user.shopId, tripId)).get(bookingId)?.balanceOwedCents ??
      null;
    const writesOff = markNeedsWriteOffRight(mark, submitted, balanceOwedCents);
    if (
      (decidesAboutMoney || writesOff) &&
      !(await canPersonRefund(db, s.user.shopId, s.user.personId))
    ) {
      // A Paid mark left blank by someone who may not write a seat off is far
      // more often a missed field than an attempted comp, so it is asked for
      // again rather than called a permission problem; a short one is told what
      // it is and what crew may do instead. Either way nothing lands.
      return decidesAboutMoney
        ? land(back, "not-authorized")
        : land(back, mark.kind === "money" ? "payment-short" : "payment-amount", {
            extra: { bid: bookingId, ...retry },
          });
    }
    let refundPatch: {
      status: PaymentStatus;
      amountCents: number;
      manualHeldCents: number;
      provider: string | null;
      providerRef: string | null;
      method: "cash" | "card" | "other" | null;
    } | null = null;
    if (externalRefund && current) {
      if (ctx.form.has("refundAmount") && version === null)
        return land(back, "invalid", { extra: { bid: bookingId } });
      const returned = readExternalRefundAmount(
        ctx.form.get("refundAmount"),
        current.manualHeldCents,
        current.currency,
      );
      if (returned === null)
        return land(back, "payment-refund-amount", { extra: { bid: bookingId } });
      const manualHeldCents = current.manualHeldCents - returned;
      const amountCents = Math.max(0, (current.amountCents ?? 0) - returned);
      refundPatch = {
        status: amountCents > 0 ? "partly_refunded" : "refunded",
        amountCents,
        manualHeldCents,
        provider: current.provider,
        providerRef: current.providerRef,
        method: current.method,
      };
    }
    const saved =
      bookingId && status.success
        ? await setBookingPayment(db, {
            shopId: s.user.shopId,
            bookingId,
            status: status.data,
            expectedPaymentEntryId: current?.id ?? null,
            currency,
            // A blank Paid mark keeps a deposit taken by hand: writing off the
            // rest never erases cash the shop already holds.
            ...held,
            // Retain the original online pointer even after its refund: a later
            // refund.failed must still be able to restore that part of the seat.
            ...(externalOnlyMixed
              ? {
                  provider: "mixed",
                  providerRef: current.providerRef,
                  manualHeldCents:
                    status.data === "refunded" ||
                    status.data === "unpaid" ||
                    status.data === "waived"
                      ? 0
                      : (held.amountCents ?? 0),
                }
              : {}),
            method: held.method,
            ...refundPatch,
            // Who marked it, on every hand mark: the trail row carries it too,
            // so a dispute about the cash box has a name to start from.
            recordedByPersonId: s.user.personId,
          })
        : null;
    // A write-off is a decision about money, and the payment trail records the
    // status it moved to but never who moved it: the activity log does (D5).
    if (saved && status.success && (status.data === "waived" || status.data === "refunded")) {
      await recordShopActivity(db, {
        shopId: s.user.shopId,
        actorPersonId: s.user.personId,
        write: {
          code: status.data === "waived" ? "payment_waived" : "payment_marked_refunded",
          bookingId,
        },
      });
    }
    // Paid on less than the seat owed: the money that came in is on the row, and
    // the rest written off is its own line, with who decided it.
    if (saved && status.success && status.data === "paid" && writesOff) {
      await recordShopActivity(db, {
        shopId: s.user.shopId,
        actorPersonId: s.user.personId,
        write: { code: "payment_balance_written_off", bookingId },
      });
    }
    // `bid` rides along so the roster can hold that diver's card open on the
    // way back: a settled card collapses, and the payment selector a staffer
    // just used must never be what collapses it out from under them.
    return saved ? land(back, "payment", { extra: { bid: bookingId } }) : land(back, "invalid");
  },
});
