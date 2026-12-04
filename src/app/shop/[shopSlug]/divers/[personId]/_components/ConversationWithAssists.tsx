import { after } from "next/server";
import type { ComponentProps } from "react";
import { languageName } from "@/components/assists/language-name";
import { getDb } from "@/db/client";
import { assistGate } from "@/features/ai/assists";
import {
  awaitsTriage,
  diverReplyLanguage,
  triageInboundMessagesSafely,
} from "@/features/ai/inbox-assists";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { assistConversationAction, translateReplyAction } from "../assist-actions";
import { ConversationSection } from "./ConversationSection";

/**
 * **The conversation, with Claude's assists when the shop has them on** (ADR
 * 20261018-claude-assists: `inbox-draft`, `translate`, `request`). Reads
 * whether the assists are on and which language the diver writes in, then
 * renders `ConversationSection` with or without them; a dark shop gets the
 * section exactly as it was, save a disabled Draft and its day back when the
 * month's AI allowance is spent. Messages nobody has read for intent and language
 * are read after the response, so the record never waits on Claude.
 */
export async function ConversationWithAssists(props: ComponentProps<typeof ConversationSection>) {
  const { entries, removed, shopSlug, personId, locale } = props;
  const first = entries[0];
  if (!first || removed) return <ConversationSection {...props} />;
  // The shop the page read the thread in: every entry is scoped to it.
  const shopId = first.direction === "inbound" ? first.message.shopId : first.reply.shopId;
  const db = await getDb();
  const [gate, replyLanguage] = await Promise.all([
    assistGate(db, shopId),
    diverReplyLanguage(db, shopId, personId),
  ]);
  if (!gate.lit) {
    // Spent this month's allowance: Draft stays, disabled, with its day back.
    const pausedUntil = gate.backOn
      ? props.t("assistsFront.pausedUntil", { date: formatCalendarDate(gate.backOn, locale) })
      : undefined;
    return <ConversationSection {...props} assistPausedUntil={pausedUntil} />;
  }
  // Newest first: the thread reads oldest first, and the latest message is the
  // one a reply answers and the one that tells Translate the diver's language.
  // Only what triage would read, so a message it skips holds no slot.
  const unread = entries
    .flatMap((entry) =>
      entry.direction === "inbound" && awaitsTriage(entry.message) ? [entry.message.id] : [],
    )
    .reverse();
  if (unread.length > 0) after(() => triageInboundMessagesSafely(db, shopId, unread));
  return (
    <ConversationSection
      {...props}
      assist={{
        run: assistConversationAction.bind(null, shopSlug, personId),
        translate: replyLanguage ? translateReplyAction.bind(null, shopSlug, personId) : null,
        diverLanguage: languageName(replyLanguage, locale),
      }}
    />
  );
}
