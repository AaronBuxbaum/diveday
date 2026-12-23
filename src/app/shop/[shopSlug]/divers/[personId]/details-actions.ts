"use server";

import { z } from "zod";
import { sendStaffReply, sendWhatsAppReopen } from "@/db/messages/staff-reply";
import { recordDraftUse } from "@/features/ai/draft-use";
import { editDiver, isDiverRemoved } from "@/features/people/divers";
import { recovered } from "@/features/platform/action-failure";
import { text } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { emergencyContactNameSchema, emergencyContactPhoneSchema } from "@/lib/messages/contact";
import { WHATSAPP_REOPEN_MESSAGES } from "@/lib/messages/inbox";
import { isPlausibleDateOfBirth } from "@/lib/people/age";
import {
  blankableDiverEmailSchema,
  diverNameSchema,
  diverPhoneSchema,
} from "@/lib/people/person-fields";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { uuidParam } from "@/lib/platform/uuid";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { backTo, diverBound, requireDiverActionContext } from "./action-helpers";

const personSchema = z.object({
  // Shared diver person-field bounds (src/lib/people/person-fields.ts); blank-able
  // email is this form's own call — clearing a wrong address to "" is valid.
  fullName: diverNameSchema,
  email: blankableDiverEmailSchema,
  phone: diverPhoneSchema,
  diveInsurance: z.string().trim().max(120),
  emergencyContactName: emergencyContactNameSchema,
  emergencyContactPhone: emergencyContactPhoneSchema,
  // Optional on the form and blank-able: H-20260724-certification-levels-agency-rules's minimum-age
  // gate fails open, so a shop that never fills this in keeps booking exactly as it does today.
  dateOfBirth: z.union([
    z.literal(""),
    z
      .string()
      .refine(isValidCalendarDate, "not a real calendar date")
      // Arrow, not a bare reference: zod passes a second argument to the
      // predicate, which would land in the injectable `now` parameter.
      .refine((value) => isPlausibleDateOfBirth(value), "not a plausible date of birth"),
  ]),
  // The "They're 18 or older" box beside a stored date: unticked posts nothing.
  adultAttested: z.literal("yes").optional(),
});
export const savePersonAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-details",
      "details",
    );
    const { base, db, staff, personId } = context;
    const parsed = personSchema.safeParse(Object.fromEntries(ctx.form));
    // `&form=` is how a code half a dozen actions emit finds its way back to the form that emitted
    // it, instead of into a banner at the top of a 6,400px page (`resolveDiverNotice`).
    if (!parsed.success) return land(backTo(base, "invalid", "details"));
    const { adultAttested, ...fields } = parsed.data;
    const saved = await editDiver(db, {
      shopId: staff.user.shopId,
      personId,
      ...fields,
      // "They're 18 or older" is this staffer's word, filed with them; it is
      // what lets a stored date of birth be emptied.
      adultAttestedByPersonId: adultAttested ? staff.user.personId : undefined,
    });
    // A record this staffer reached but cannot write is either removed since (read-only) or merged
    // away; neither is an email conflict, so it is not worded as one.
    const notice = saved.ok
      ? saved.adultAnswerUnused
        ? "person-saved-adult-answer-unused"
        : "person-saved"
      : saved.reason === "email_in_use"
        ? "duplicate"
        : saved.reason === "age_unstated"
          ? "date-of-birth-age-unstated"
          : saved.reason === "date_of_birth_required"
            ? "date-of-birth-course-minimum-age"
            : (await isDiverRemoved(db, staff.user.shopId, personId))
              ? "removed-read-only"
              : "invalid";
    return land(backTo(base, notice, "details"));
  },
});

// `assistDraft` is what Claude drafted into the box, when it did: only its use is kept.
const replyForm = z.object({ messageId: text(), body: text(), assistDraft: text() });

/**
 * **Answer the diver, in the channel they wrote on** (ADR 20260907-two-way-inbox). **Every live
 * staff role may send as the shop** (H-20260724-staff-role-reach,
 * `docs/product/human-decisions/README.md`): the argument which opened the inbox to reading extends
 * to writing — there is no narrower gate on sending than there is on looking.
 */
export const replyToDiverAction = defineAction({
  gate: "staff",
  bound: diverBound,
  input: replyForm,
  run: async (ctx, form, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-reply",
      "reply",
    );
    const { base, db, staff, personId } = context;
    // A posted id is caller-controlled: narrowed before it reaches a `uuid` comparison, and
    // answered with the same "no such message" a wrong-record or wrong-tenant id gets.
    const messageId = uuidParam(form.messageId);
    if (!messageId) {
      return land(backTo(base, "reply-message-not-found", "reply"));
    }
    const sendAllowed = await checkRateLimit(
      rateLimitKey("staff-send", "reply", staff.user.personId),
      RATE_LIMITS.staffSendByActor,
    );
    if (!sendAllowed.allowed) {
      return land(backTo(base, "reply-send-limit", "reply"));
    }
    const result = await sendStaffReply(db, {
      shopId: staff.user.shopId,
      personId,
      messageId,
      body: form.body,
      sentByPersonId: staff.user.personId,
    });
    if (result.status === "sent") {
      // A measurement, never a reason to show a sent reply as failed.
      await recovered("reply_draft_use", null, () =>
        recordDraftUse(db, {
          shopId: staff.user.shopId,
          replyId: result.replyId,
          draft: form.assistDraft,
          sent: form.body,
        }),
      );
    }
    // `noticeUrl` kebabs the code, so a domain reason spelt snake_case needs no translation here.
    const notice = result.status === "sent" ? "reply-sent" : `reply-${result.reason}`;
    return land(backTo(base, notice, "reply"));
  },
});

const reopenForm = z.object({ messageId: text(), message: z.enum(WHATSAPP_REOPEN_MESSAGES) });

/**
 * **Ask the diver to write back on WhatsApp**, once a typed reply can no longer go
 * (`sendWhatsAppReopen`).
 */
export const reopenWhatsAppAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-reply",
      "reply",
    );
    const { base, db, staff, personId } = context;
    const parsed = reopenForm.safeParse(Object.fromEntries(ctx.form));
    const messageId = parsed.success ? uuidParam(parsed.data.messageId) : null;
    if (!parsed.success || !messageId) {
      return land(backTo(base, "reopen-message-not-found", "reply"));
    }
    const sendAllowed = await checkRateLimit(
      rateLimitKey("staff-send", "reply", staff.user.personId),
      RATE_LIMITS.staffSendByActor,
    );
    if (!sendAllowed.allowed) {
      return land(backTo(base, "reopen-send-limit", "reply"));
    }
    const result = await sendWhatsAppReopen(db, {
      shopId: staff.user.shopId,
      personId,
      messageId,
      message: parsed.data.message,
      sentByPersonId: staff.user.personId,
    });
    const notice =
      result.status === "sent"
        ? "reopen-sent"
        : result.status === "failed"
          ? "reopen-send-failed"
          : `reopen-${result.reason}`;
    return land(backTo(base, notice, "reply"));
  },
});
