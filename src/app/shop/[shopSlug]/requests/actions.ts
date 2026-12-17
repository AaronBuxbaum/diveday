"use server";

import { z } from "zod";
import { setDateInterestOutcome } from "@/db/bookings/interests";
import { sendInterestReply } from "@/features/bookings/interest-replies";
import { parseForm, single } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { nowDate } from "@/lib/time/clock";

const outcomeForm = z.object({
  requestId: single(z.uuid()),
  // "open" is Reopen; a booking stamps `booked` from the seat itself, never here.
  outcome: single(z.enum(["done", "open"])),
});

/**
 * **Close a request, or reopen it**. Every live staff role reads the Requests page, so every one
 * may tick a lead it has answered.
 */
export const setRequestOutcomeAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { shopId, db } = ctx;
    const back = ctx.path("requests");
    const parsed = parseForm(outcomeForm, ctx.form);
    if (parsed.ok) {
      await setDateInterestOutcome(db, {
        shopId,
        interestId: parsed.data.requestId,
        outcome: parsed.data.outcome === "done" ? "done" : null,
        now: nowDate(),
      });
    }
    return land(back);
  },
});

const replyForm = z.object({
  requestId: single(z.uuid()),
  // The words are checked by `sendInterestReply` (empty, too long), which
  // answers with a code; refusing here would say less.
  body: single(z.string()),
  // A private charter's whole-boat quote, in the shop's major unit; blank is none.
  quote: single(z.string()).optional(),
});

/** The outcomes a reply lands back on the Requests page with. */
export type RequestReplyNotice =
  | "reply-sent"
  | "reply-closed"
  | "reply-failed"
  | "reply-refused"
  | "reply-capped"
  | "reply-bad-quote"
  | "reply-quote-not-allowed"
  | "reply-send-limit";

/**
 * **Reply to a request from DiveDay**. Every live staff role reads the Requests page and may answer
 * a lead on it, as with Mark done.
 */
export const replyToRequestAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { session, shopId, db } = ctx;
    const back = ctx.path("requests");
    const parsed = parseForm(replyForm, ctx.form);
    if (!parsed.ok) return land(back, "reply-refused");
    // Bounded per staffer like every other one-tap send outside the shop.
    const sendAllowed = await checkRateLimit(
      rateLimitKey("staff-send", "interest-reply", session.user.personId),
      RATE_LIMITS.staffSendByActor,
    );
    if (!sendAllowed.allowed) {
      return land(back, "reply-send-limit", { extra: { request: parsed.data.requestId } });
    }
    const result = await sendInterestReply(db, {
      shopId,
      interestId: parsed.data.requestId,
      body: parsed.data.body,
      quote: parsed.data.quote ?? null,
      sentByPersonId: session.user.personId,
      now: nowDate(),
    });
    const notice: RequestReplyNotice =
      result.status === "sent"
        ? "reply-sent"
        : result.status === "failed"
          ? "reply-failed"
          : result.reason === "not_open"
            ? "reply-closed"
            : result.reason === "capped"
              ? "reply-capped"
              : result.reason === "bad_quote"
                ? "reply-bad-quote"
                : result.reason === "quote_not_allowed"
                  ? "reply-quote-not-allowed"
                  : "reply-refused";
    const row = notice !== "reply-sent" && notice !== "reply-closed";
    return land(back, notice, { extra: row ? { request: parsed.data.requestId } : undefined });
  },
});
