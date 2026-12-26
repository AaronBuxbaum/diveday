"use server";

import { z } from "zod";
import { addToWaitlistAction } from "@/app/shop/[shopSlug]/trips/[id]/roster-seating-actions";
import { askForDate } from "@/db/bookings/interests";
import { discardFormDraft, recordFormDraft } from "@/features/platform/form-drafts";
import { blankAsAbsent, formValue, parseForm, single } from "@/features/platform/form-parse";
import { type ActionContext, defineAction, land } from "@/features/platform/server-action";
import {
  type CallOutcome,
  type CallRefusal,
  callPanelHref,
  callRefusal,
  isCallOutcome,
} from "@/lib/messages/took-a-call";
import {
  blankableDiverEmailSchema,
  diverNameSchema,
  diverPhoneSchema,
} from "@/lib/people/person-fields";
import { mustExist } from "@/lib/platform/must-exist";
import { isValidCalendarDate } from "@/lib/time/calendar-date";

/**
 * **A call with no seat to book** (N-22): one submission from the desk phone in the shop home's Add
 * a booking panel (`?call=1`), routed to whichever of two existing writers the call turned out to
 * be about.
 */

/** A `<input type="date">` value, refused unless it is a date that exists. */
const calendarDate = z.string().refine(isValidCalendarDate);

/** Everything the form can submit. */
const callSchema = z.object({
  fullName: single(diverNameSchema),
  email: blankAsAbsent(blankableDiverEmailSchema),
  phone: blankAsAbsent(diverPhoneSchema),
  tripId: blankAsAbsent(z.uuid()),
  interest: blankAsAbsent(z.string().trim().max(200)),
  preferredDate: blankAsAbsent(calendarDate),
  divers: blankAsAbsent(z.coerce.number().int().min(1).max(12)),
  message: blankAsAbsent(z.string().trim().max(1500)),
});
const callOutcomeForm = z.object({ outcome: formValue() });

const REFUSAL_NOTICE = {
  name: "call-name",
  reply: "call-reply",
  email: "call-email",
  departure: "call-departure",
  interest: "call-interest",
} as const satisfies Record<CallRefusal, string>;

type CallNotice = (typeof REFUSAL_NOTICE)[CallRefusal] | "call-invalid" | "call-waitlist-off";

/** Back to the phone, saying which answer is still missing. */
function refuse(ctx: ActionContext, notice: CallNotice, outcome: CallOutcome | null) {
  // The chosen branch rides back so the form reopens on it: a refusal that
  // collapsed the caller's answer to "nothing chosen" would make the staffer
  // re-read three options with somebody on the line.
  return land(callPanelHref(ctx.shopSlug, {}, "call"), notice, {
    extra: { outcome: outcome ?? undefined },
  });
}

export const tookACallAction = defineAction({
  gate: "staff",
  input: callOutcomeForm,
  run: async (ctx, { outcome: rawOutcome }) => {
    const { db, session, form: formData } = ctx;
    const shop = await ctx.shop();
    const outcome = isCallOutcome(rawOutcome) ? rawOutcome : null;
    if (!outcome) return refuse(ctx, "call-invalid", null);

    const parsed = parseForm(callSchema, formData);
    if (!parsed.ok) return refuse(ctx, "call-invalid", outcome);

    const refusal = callRefusal(outcome, parsed.data);
    if (refusal) return refuse(ctx, REFUSAL_NOTICE[refusal], outcome);

    // **A wait list switched off is asked before the draft goes**: the form drawn before the switch
    // went off can still post "wait list", and the trip page's writer would refuse it after the
    // caller's details were gone.
    if (outcome === "waitlist" && !shop.waitlistEnabled) {
      await recordFormDraft(db, {
        shopId: shop.id,
        personId: session.user.personId,
        form: "took_a_call",
        fields: [...formData].flatMap(([key, value]): [string, string][] =>
          typeof value === "string" && key !== "outcome" ? [[key, value]] : [],
        ),
      });
      return refuse(ctx, "call-waitlist-off", "date-request");
    }

    const { fullName, email, phone, tripId, interest, preferredDate, divers, message } =
      parsed.data;

    if (outcome === "date-request") {
      // The request and the half-typed copy it replaces: one goes only when the other is down.
      await db.transaction(async (tx) => {
        await askForDate(tx, {
          shopId: shop.id,
          // Always an interest, never a course: the desk is writing down what somebody said on the
          // phone, and picking a course row for them would be the staffer's guess recorded as the
          // caller's words.
          interest,
          name: fullName,
          email,
          phone,
          preferredDate,
          partySize: divers,
          message,
          // The staffer who took the call; a diver's own form leaves this null.
          createdByPersonId: session.user.personId,
        });
        await discardFormDraft(tx, shop.id, session.user.personId, "took_a_call");
      });
      return land(ctx.path("requests"), "call-logged");
    }

    // The wait list hands off to the trip page's own writer, which redirects.
    await discardFormDraft(db, shop.id, session.user.personId, "took_a_call");
    const handoff = new FormData();
    handoff.set("fullName", fullName);
    if (email) handoff.set("email", email);
    if (phone) handoff.set("phone", phone);
    return addToWaitlistAction(mustExist(tripId, "the wait list's departure"), handoff);
  },
});
