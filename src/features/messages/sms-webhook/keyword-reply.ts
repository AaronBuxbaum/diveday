import { and, asc, desc, eq, gt, gte, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { recordInboundMessage } from "@/db/messages/inbound-messages";
import { bookings, inboundMessages, people, shops, trips } from "@/db/schema";
import { notRehearsal, seatHeld } from "@/db/trips/trips";
import {
  CONFIRMATION_WINDOW_MS,
  handleInboundReplyKeyword,
  parseReplyKeyword,
  type ReplyKeywordOutcome,
} from "@/features/messages/reply-keywords";
import { normalizePhoneAddress } from "@/lib/messages/inbox";
import type { SmsProvider } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";

export type SmsKeywordText = {
  phone: string;
  body: string;
  receivedAt: Date;
  providerMessageId: string;
  senderShopId?: string | null;
};

/** A `C`, `M` or code by text, as on WhatsApp (H-20261220-reply-keywords-by-text). */
export async function handleSmsKeyword(
  db: AppDb,
  text: SmsKeywordText,
  options: { now?: Date; sms?: SmsProvider } = {},
): Promise<ReplyKeywordOutcome | "no_shop" | "duplicate" | "invalid_address"> {
  const { now = nowDate() } = options;
  const shopId = text.senderShopId ?? (await shopForKeyword(db, text, now));
  if (!shopId) return "no_shop";
  const filed = await recordInboundMessage(db, {
    shopId,
    channel: "sms",
    fromAddress: text.phone,
    body: text.body,
    receivedAt: text.receivedAt,
    providerMessageId: text.providerMessageId,
    senderAuthenticated: true,
  });
  if (filed.status !== "recorded") return filed.status;
  return await handleInboundReplyKeyword(db, {
    shopId,
    inboundMessageId: filed.id,
    now,
    ...(options.sms ? { sms: options.sms } : {}),
  });
}

async function shopForKeyword(db: AppDb, text: SmsKeywordText, now: Date): Promise<string | null> {
  const parsed = parseReplyKeyword(text.body);
  if (parsed.kind === "code") {
    const [pending] = await db
      .select({ shopId: inboundMessages.shopId })
      .from(inboundMessages)
      .where(
        and(
          eq(inboundMessages.channel, "sms"),
          eq(inboundMessages.fromAddress, normalizePhoneAddress(text.phone) ?? ""),
          eq(inboundMessages.keywordIntent, "cancel"),
          isNull(inboundMessages.deletedAt),
          gte(inboundMessages.receivedAt, new Date(now.getTime() - 2 * CONFIRMATION_WINDOW_MS)),
        ),
      )
      .orderBy(desc(inboundMessages.receivedAt), desc(inboundMessages.threadSeq))
      .limit(1);
    return pending?.shopId ?? null;
  }
  const [soonest] = await db
    .select({ shopId: bookings.shopId })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, bookings.shopId)))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(
      and(
        eq(shops.isDemo, false),
        eq(people.phone, text.phone),
        isNull(people.anonymizedAt),
        seatHeld,
        eq(trips.status, "scheduled"),
        notRehearsal(trips),
        gt(trips.startsAt, now),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(1);
  return soonest?.shopId ?? null;
}
