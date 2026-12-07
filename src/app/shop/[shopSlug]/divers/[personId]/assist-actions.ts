"use server";

import { z } from "zod";
import { personThread } from "@/db/messages/inbound-messages";
import { bookingAskFromMessage } from "@/features/ai/booking-ask-assists";
import { draftReplyOutcome, translateReplyFor } from "@/features/ai/inbox-assists";
import { recordFormDraftIfVacant } from "@/features/platform/form-drafts";
import { type ActionContext, defineAnswer } from "@/features/platform/server-action";
import { REPLY_BODY_MAX_LENGTH } from "@/lib/messages/inbox";
import { callPanelHref } from "@/lib/messages/took-a-call";
import { uuidParam } from "@/lib/platform/uuid";
import { diverBound, isLiveStaff } from "./action-helpers";

/**
 * **The composer's two assists** (ADR 20261018-claude-assists; `inbox-draft`
 * and `translate`). Each answers text for the reply box, or null, and writes
 * nothing: the staffer reads it, edits it and sends it with the composer's own
 * Send. The record is the session's shop's, whatever the form carried; a
 * person id that names nobody in it answers null like a dark assist.
 */
async function composerContext(ctx: ActionContext, rawPersonId: string) {
  const personId = uuidParam(rawPersonId);
  if (!personId) return null;
  if (!(await isLiveStaff(ctx.db, ctx.shopId, ctx.personId))) return null;
  return { db: ctx.db, shopId: ctx.shopId, personId, staffId: ctx.personId };
}

/** What the one Draft button did with the diver's latest message. */
export type ConversationAssistResult =
  | { kind: "reply"; text: string }
  | { kind: "request"; href: string; text: string | null }
  | {
      kind: "none";
      reason: "unavailable" | "declined" | "nothing-to-answer" | "draft-exists";
    };

/**
 * **The conversation's one assist.** Reads the diver's latest message: when it
 * asks for a booking, the Took-a-call form is filled from it and a link to it
 * comes back beside a drafted reply, so the staffer stays where they are;
 * otherwise a reply is drafted into the reply box. Neither records anything. A request that cannot be kept (an unfinished call
 * form is already open) falls back to a reply, and says nothing is lost.
 */
export const assistConversationAction = defineAnswer({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, personId): Promise<ConversationAssistResult> => {
    const context = await composerContext(ctx, personId);
    if (!context) return { kind: "none", reason: "unavailable" };
    const { db, shopId } = context;
    const latest = (await personThread(db, shopId, context.personId))
      .filter((entry) => entry.direction === "inbound" && entry.message.channel !== "page")
      .at(-1);
    let draftExists = false;
    if (latest?.direction === "inbound") {
      const ask = await bookingAskFromMessage(db, { shopId, messageId: latest.message.id });
      const fields = ask ? Object.entries(ask.fields).filter(([, value]) => value) : [];
      // An outcome alone is not a request: at least two fields must have filled.
      if (ask && fields.length >= 2) {
        const saved = await recordFormDraftIfVacant(db, {
          shopId,
          personId: context.staffId,
          form: "took_a_call",
          fields,
        });
        if (saved === "saved") {
          const reply = await draftReplyOutcome(db, { shopId, personId: context.personId });
          return {
            kind: "request",
            href: callPanelHref(ctx.shopSlug, { outcome: "date-request" }, "call"),
            text: "reason" in reply ? null : reply.text,
          };
        }
        draftExists = saved === "exists";
      }
    }
    const reply = await draftReplyOutcome(db, { shopId, personId: context.personId });
    if ("reason" in reply === false) return { kind: "reply", text: reply.text };
    return { kind: "none", reason: draftExists ? "draft-exists" : reply.reason };
  },
});

/** The staffer's reply in the language the diver last wrote in. */
export const translateReplyAction = defineAnswer({
  gate: "staff",
  bound: diverBound,
  takes: "args",
  input: z.tuple([z.string().max(REPLY_BODY_MAX_LENGTH)]),
  invalid: () => null,
  run: async (ctx, [text], personId): Promise<string | null> => {
    const context = await composerContext(ctx, personId);
    if (!context) return null;
    return translateReplyFor(context.db, {
      shopId: context.shopId,
      personId: context.personId,
      text,
    });
  },
});
