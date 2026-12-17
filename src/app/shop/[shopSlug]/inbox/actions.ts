"use server";

import { notFound } from "next/navigation";
import { z } from "zod";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import {
  deleteStrangerInboundMessage,
  getInboundMessage,
  markInboundAnswered,
  reopenInboundMessage,
} from "@/db/messages/inbound-messages";
import { requireStaffSession } from "@/features/accounts/session";
import { markMessageRunningLate } from "@/features/boarding/running-late";
import { parseForm } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";

/** A row's "⋯" posts its message id, and Done/Reopen says which. */
const messageForm = z.object({ messageId: z.string().default(""), done: z.string().optional() });

/** "Mark running late for {trip}" posts the message and the seat the desk chose. */
const doneMessageForm = messageForm.extend({ receivedAt: z.iso.datetime() });

const lateForm = z.object({
  messageId: z.string().default(""),
  bookingId: z.string().default(""),
});

/** The shared live-staff and shop-binding gate for inbox writes. */
async function requireInboxActionContext() {
  const session = await requireStaffSession();
  const inbox = shopPath(session.user.shopSlug, "inbox");
  const db = await getDb();
  if (!(await loadActiveStaffRoles(db, session.user.shopId, session.user.personId))) notFound();
  return { session, inbox, db };
}

/**
 * **Delete a message from a sender nobody on the roster holds** (ADR 20260907-two-way-inbox,
 * decision 9 and its delete amendment). **The gate is a live staff session and nothing more**, the
 * surface's own gate (ADR 20260907-two-way-inbox).
 */
export const deleteInboxMessageAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { session, inbox, db } = await requireInboxActionContext();

    // A posted id is caller-controlled, so it is narrowed before it reaches a `uuid` comparison —
    // an unparseable one would otherwise be a 500 rather than a refusal (src/lib/platform/uuid.ts).
    const parsed = parseForm(messageForm, ctx.form);
    const messageId = parsed.ok ? uuidParam(parsed.data.messageId) : null;
    if (!messageId) return land(inbox, "gone");

    const deleted = await deleteStrangerInboundMessage(db, session.user.shopId, messageId);
    return land(inbox, deleted ? "deleted" : "gone");
  },
});

/** **Mark a message done, or put it back on the worklist** (the row's "⋯"). */
export const setInboxMessageDoneAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { session, inbox, db } = await requireInboxActionContext();

    const parsed = parseForm(doneMessageForm, ctx.form);
    const messageId = parsed.ok ? uuidParam(parsed.data.messageId) : null;
    if (!parsed.ok || !messageId) return land(inbox, "gone");

    const done = parsed.data.done !== "false";
    const receivedAt = new Date(parsed.data.receivedAt);
    const changed = done
      ? await markInboundAnswered(db, session.user.shopId, messageId, nowDate(), receivedAt)
      : await reopenInboundMessage(db, session.user.shopId, messageId, receivedAt);
    return land(changed ? inbox : noticeUrl(inbox, "gone"));
  },
});

/**
 * **Mark the sender running late, from what they wrote**: the same mark the diver's own tap sets,
 * on the seat the row named, so the roster and the manifest show it. The message text is never read
 * (ADR 20260909-reply-keywords).
 */
export const markInboxSenderLateAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { session, inbox, db } = await requireInboxActionContext();

    const parsed = parseForm(lateForm, ctx.form);
    const messageId = parsed.ok ? uuidParam(parsed.data.messageId) : null;
    const bookingId = parsed.ok ? uuidParam(parsed.data.bookingId) : null;
    if (!parsed.ok || !messageId || !bookingId) {
      return land(inbox, "gone");
    }

    const message = await getInboundMessage(db, session.user.shopId, messageId);
    if (!message?.personId) return land(inbox, "gone");

    const outcome = await markMessageRunningLate(db, {
      shopId: session.user.shopId,
      personId: message.personId,
      bookingId,
      receivedAt: message.receivedAt,
      now: nowDate(),
      actorPersonId: session.user.personId,
    });
    return land(inbox, outcome.status === "closed" ? "late-closed" : "late-marked");
  },
});
