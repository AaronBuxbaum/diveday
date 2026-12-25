"use server";

import { z } from "zod";
import { recordShopActivity } from "@/db/day/shop-activity";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import type { PaymentStatus } from "@/db/schema";
import { paymentMarkFactsForTrip } from "@/features/money/payment-marks";
import { single, text } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { centsOrZero } from "@/lib/money/cents";
import {
  addsToHeldMoney,
  HAND_MARK_STATUSES,
  handMoneyAfterMark,
  markNeedsWriteOffRight,
  owedBeforeHandMark,
  readExternalRefundAmount,
  readPaymentMarkForm,
} from "@/lib/money/payment-marks";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { PAYMENT_STATUS_TABLE } from "@/lib/money/payment-status";
import { paymentTransitionAllowed } from "@/lib/money/payment-transition";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { requireRosterBooking } from "./roster-booking";
import { refundGate, tripBound, tripPage } from "./trip-config";

const markPaymentForm = z.object({
  bookingId: text(),
  status: single(z.enum(HAND_MARK_STATUSES).optional()),
});

export const markPaymentAction = defineAction({
  gate: "staff",
  asks: refundGate,
  bound: tripBound,
  input: markPaymentForm,
  invalid: (ctx, _refused, tripId) => land(tripPage(ctx, tripId), "invalid"),
  run: async (ctx, form, tripId) => {
    const back = tripPage(ctx, tripId);
    const { bookingId, status: submitted } = form;
    // **Recording money is crew work; deciding about money is not.** Counter cash
    // at the dock is exactly front-desk work, so `paid` and `deposit_paid` stay
    // open to every staff member. `waived` is a free seat and `refunded` marks a
    // booking refunded *without moving any money* — taking it out of
    // `COLLECTED_PAYMENT_STATUSES` and silently reducing the shop's reported
    // revenue for the month. Both are the write-off that `can(…, "refund")` gates
    // everywhere else, and this action accepted the whole enum from the form
    //
    // **The gate is on the transition, not the destination.** Asking only "is
    // this staffer entering a write-off" left the way *out* of one wide open:
    // `setSeatSource` trusts its caller (only `setBookingPaymentIfNotFinal`
    // refuses to overwrite a final status), so a captain could take a booking the
    // owner had already refunded and mark it `paid` again. That is not a wording
    // problem — it raises reported revenue on money that was returned, wipes the
    // row's pointer at the real Stripe refund, and puts the seat back into
    // the owed-refund read (`src/db/platform/unfinished.ts`), whose own docstring calls a `paid` row on
    // a cancelled trip "the obvious way to get this wrong".
    const db = ctx.db;
    const s = ctx.session;
    await requireRosterBooking(db, {
      shopId: s.user.shopId,
      tripId,
      bookingId,
      back: noticeUrl(back, "invalid"),
    });
    const current = await getBookingPayment(db, s.user.shopId, bookingId);
    const version = ctx.form.get("paymentEntryId");
    if (version !== null && String(version) !== (current?.id ?? "")) {
      return land(back, "invalid", { extra: { bid: bookingId } });
    }
    // Checked before the gate: the control keeps a booking's *current* status
    // selectable, so a captain looking at a waived seat can submit `waived`
    // unchanged. Nothing is decided by a tap that changes nothing, and refusing
    // it would be a confusing refusal rather than a protection.
    if (submitted === undefined) return land(back, "payment", { extra: { bid: bookingId } });
    // Counter cash is still money the shop took in its own currency — stamping this row `usd` by
    // default would tell a Mexican shop's diver their balance was in dollars.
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
    if (
      !paymentTransitionAllowed(
        current,
        { status: submitted, takesNewMoney: mark.kind === "money" },
        "hand",
      )
    )
      return land(back, "invalid", { extra: { bid: bookingId } });
    const facts = (await paymentMarkFactsForTrip(db, s.user.shopId, tripId)).get(bookingId);
    const paidOnlyExtras = facts?.paidOnlyExtras ?? false;
    const receiptAfterRefund = current?.status === "refunded" && mark.kind === "money";
    // An unchanged status changes nothing unless it brings money the row does
    // not already hold: a staffer recording the cash on a seat already marked
    // paid is a real write, and a re-submit with the amount left blank is not
    // a request to wipe one.
    const seat = current ? { ...current, paidOnlyExtras } : null;
    const incrementalReceipt =
      seat !== null && addsToHeldMoney(seat) && (mark.kind === "money" || mark.kind === "no_money");
    if (incrementalReceipt && version === null)
      return land(back, "invalid", { extra: { bid: bookingId } });
    const byHand = handMoneyAfterMark(seat, mark);
    if (
      current?.status !== undefined &&
      !paidOnlyExtras &&
      current.status === submitted &&
      (mark.kind !== "money" ||
        (current.handHeldCents === byHand.holds && current.method === byHand.method))
    ) {
      return land(back, "payment", { extra: { bid: bookingId } });
    }
    // **A hand mark never touches a seat paid online** (security review, batch
    // 6). `setSeatSource` writes the whole row, so any hand mark here nulled
    // `provider`/`providerRef` and the automatic refund lost the payment it
    // would reverse. Money that came through Stripe goes back through Stripe:
    // the seat's own refund, never this control.
    const externalOnlyMixed =
      !receiptAfterRefund &&
      current?.alsoByHand === true &&
      (!isCapturedPaymentStatus(current.status) || current.amountCents === current.handHeldCents);
    const externalRefund = submitted === "refunded" && (current?.handHeldCents ?? 0) > 0;
    const besideTheReceipt = incrementalReceipt || externalOnlyMixed || externalRefund;
    if (current?.provider && !besideTheReceipt && !receiptAfterRefund) {
      return land(back, "payment-online", { extra: { bid: bookingId } });
    }
    if (incrementalReceipt && current?.currency !== currency) {
      return land(back, "invalid", { extra: { bid: bookingId } });
    }
    const reducesManualMoney = centsOrZero(current?.handHeldCents) > centsOrZero(byHand.holds);
    const clearsCapturedMark =
      submitted === "unpaid" &&
      current?.provider === null &&
      isCapturedPaymentStatus(current.status);
    const decidesAboutMoney =
      reducesManualMoney ||
      clearsCapturedMark ||
      PAYMENT_STATUS_TABLE[submitted].handMark === "write_off" ||
      (current?.status !== undefined &&
        PAYMENT_STATUS_TABLE[current.status].handMark === "write_off" &&
        !receiptAfterRefund &&
        !paidOnlyExtras);
    // What the seat owes before this mark: Paid on less is the rest written off.
    const balanceOwedCents = owedBeforeHandMark(current?.status, facts);
    const writesOff = markNeedsWriteOffRight(mark, submitted, balanceOwedCents);
    if ((decidesAboutMoney || writesOff) && !(await ctx.allowed())) {
      // A Paid mark left blank by someone who may not write a seat off is far
      // more often a missed field than an attempted comp, so it is asked for
      // again rather than called a permission problem; a short one is told what
      // it is and what crew may do instead. Either way nothing lands.
      return decidesAboutMoney
        ? ctx.refuse()
        : land(back, mark.kind === "money" ? "payment-short" : "payment-amount", {
            extra: { bid: bookingId, ...retry },
          });
    }
    let after: { status: PaymentStatus } & typeof byHand = { status: submitted, ...byHand };
    if (externalRefund && current) {
      if (ctx.form.has("refundAmount") && version === null)
        return land(back, "invalid", { extra: { bid: bookingId } });
      const returned = readExternalRefundAmount(
        ctx.form.get("refundAmount"),
        current.handHeldCents,
        current.currency,
      );
      if (returned === null)
        return land(back, "payment-refund-amount", { extra: { bid: bookingId } });
      after = {
        status: centsOrZero(current.amountCents) > returned ? "partly_refunded" : "refunded",
        holds: current.handHeldCents - returned,
        method: current.method,
      };
    }
    const amountUnstated = after.holds === null && isCapturedPaymentStatus(after.status);
    const { provider = null, providerRef = null } =
      current && besideTheReceipt && !amountUnstated ? current : {};
    const saved = bookingId
      ? await setSeatSource(db, {
          // A blank Paid mark keeps a deposit taken by hand: writing off the
          // rest never erases cash the shop already holds.
          source: { from: "hand", holds: after.holds },
          shopId: s.user.shopId,
          bookingId,
          status: after.status,
          expectedPaymentEntryId: current?.id ?? null,
          currency,
          // Retain the original online pointer even after its refund: a later
          // refund.failed must still be able to restore that part of the seat.
          provider,
          providerRef,
          method: after.method,
          // Who marked it, on every hand mark: the trail row carries it too,
          // so a dispute about the cash box has a name to start from.
          recordedByPersonId: s.user.personId,
        })
      : null;
    // A write-off is a decision about money, and the payment trail records the
    // status it moved to but never who moved it: the activity log does (D5).
    if (saved && (submitted === "waived" || submitted === "refunded")) {
      await recordShopActivity(db, {
        shopId: s.user.shopId,
        actorPersonId: s.user.personId,
        write: {
          code: submitted === "waived" ? "payment_waived" : "payment_marked_refunded",
          bookingId,
        },
      });
    }
    // Paid on less than the seat owed: the money that came in is on the row, and
    // the rest written off is its own line, with who decided it.
    if (saved && submitted === "paid" && writesOff) {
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
