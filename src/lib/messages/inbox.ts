import type { MessageChannel } from "@/lib/messages/channels";
import { type Email, toEmail } from "@/lib/people/email";
import { phoneDigits } from "@/lib/people/person-fields";
import { toE164 } from "@/lib/people/phone";
import { isUuid } from "@/lib/platform/uuid";
import { HOUR_MS } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

/** The shop inbox's rules (ADR 20260907-two-way-inbox), codes and values only; words in `staff/inbox.json`. */

/** A channel a diver can write in on, and a webhook files. */
export type InboundChannel = MessageChannel;

/** Every source an Inbox row can have; a `page` row (H-20261014-ask-to-move) has no address and is never a reply target. */
export type InboxChannel = InboundChannel | "page";

/** How close to departure an "Ask to move" also emails owners and managers. */
const MOVE_ASK_ALERT_WINDOW_MS = 24 * HOUR_MS;

/** Whether an ask filed `now` about a seat leaving at `startsAt` emails staff. */
export function moveAskAlertDue(startsAt: Date, now: Date): boolean {
  return (
    !hasSailed(startsAt, now) && startsAt.getTime() - now.getTime() <= MOVE_ASK_ALERT_WINDOW_MS
  );
}

/** The longest note a diver may add to an "Ask to move" (H-20261014-ask-to-move). */
export const MOVE_ASK_NOTE_MAX_LENGTH = 500;

/** One provider id per booking and departure, so repeats are one row and a moved seat can ask again. */
export function moveAskProviderId(bookingId: string, tripId: string): string {
  return `move-ask:${bookingId}:${tripId}`;
}

/** How much of a diver's message is kept; the row is not an archive of a quoted thread. */
export const INBOUND_BODY_MAX_LENGTH = 20_000;

/** How much a staffer may write back in one go. */
export const REPLY_BODY_MAX_LENGTH = 4_000;

/** Meta's 24-hour customer-service window for free-form text; outside it only an approved template goes. */
export const WHATSAPP_REPLY_WINDOW_MS = 24 * HOUR_MS;

/** The local-part prefix of every shop's inbound reply address. */
const INBOUND_REPLY_PREFIX = "reply+";

/**
 * The bare, lower-cased mailbox from an email header, or null. The mailbox is the last angle-addr: a
 * quoted display name can hold `<…>`, and reading it would file a DMARC-passing stranger's mail on a
 * named diver's record (`/api/webhooks/email-inbound`). Pinned by `src/lib/messages/inbox.test.ts`.
 */
export function normalizeEmailAddress(raw: string | null | undefined): Email | null {
  if (!raw) return null;
  const angled = [...raw.matchAll(/<([^<>]*)>/g)].at(-1);
  const candidate = toEmail(angled?.[1] ?? raw);
  // An addr-spec, not merely "has an @": anything else is refused, never normalised.
  if (!/^[^\s@<>",;]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(candidate)) return null;
  return candidate;
}

/**
 * Whether a stored phone is the one a message came from: the stored side resolved to E.164 against the
 * shop's country, then compared for equality (a suffix rule once filed strangers on named divers).
 * Writers already store E.164 (`storedPhone`); the country is a fallback. With no country or an
 * unresolvable number, exact digits only.
 */
export function phoneMatches(
  storedPhone: string | null | undefined,
  inboundDigits: string,
  shopCountry: string | null | undefined,
): boolean {
  if (!storedPhone || !inboundDigits) return false;
  const stored = phoneDigits(storedPhone);
  if (stored.length === 0) return false;
  const normalized = toE164(storedPhone, shopCountry);
  return normalized ? phoneDigits(normalized) === inboundDigits : stored === inboundDigits;
}

/** The digits-only form a WhatsApp or SMS sender is compared and stored as. */
export function normalizePhoneAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = phoneDigits(raw);
  return digits.length >= 7 ? digits : null;
}

/** The destination a reply goes to, human-readable: email verbatim, a phone as `+digits` with no guessed grouping. */
export function replyDestination(channel: InboundChannel, fromAddress: string): string {
  if (channel === "email") return fromAddress;
  return fromAddress.startsWith("+") ? fromAddress : `+${fromAddress}`;
}

/** The address a shop's outbound mail asks replies to go to. */
export function inboundReplyAddress(token: string, domain: string): string {
  return `${INBOUND_REPLY_PREFIX}${token.toLowerCase()}@${domain.toLowerCase()}`;
}

/** The shop token from an address we own, or null. Case-insensitive, strict on shape: the token names the tenant. */
export function parseInboundReplyToken(
  address: string | null | undefined,
  domain: string,
): string | null {
  const normalized = normalizeEmailAddress(address);
  if (!normalized) return null;
  const at = normalized.lastIndexOf("@");
  if (normalized.slice(at + 1) !== domain.toLowerCase()) return null;
  const local = normalized.slice(0, at);
  if (!local.startsWith(INBOUND_REPLY_PREFIX)) return null;
  const token = local.slice(INBOUND_REPLY_PREFIX.length);
  return isUuid(token) ? token : null;
}

/** Whether a free-text WhatsApp reply may still go out; `null` (never wrote) is closed. */
export function whatsAppReplyWindowOpen(lastInboundAt: Date | null, now: Date): boolean {
  if (!lastInboundAt) return false;
  const age = now.getTime() - lastInboundAt.getTime();
  return age >= 0 && age < WHATSAPP_REPLY_WINDOW_MS;
}

/**
 * The approved WhatsApp asks to write back after the window closed: fixed bundle sentences through the
 * courtesy template, so nothing a staffer types goes out as a template.
 */
export const WHATSAPP_REOPEN_MESSAGES = ["answer_ready", "question", "follow_up"] as const;
export type WhatsAppReopenMessage = (typeof WHATSAPP_REOPEN_MESSAGES)[number];

/**
 * When the shop last asked this diver to write back, or null since they last wrote: a reply a full
 * window after their message can only have been a template. One ask per silence.
 */
export function whatsAppReopenSentAt(
  lastInboundAt: Date | null,
  sentWhatsAppReplies: readonly Date[],
): Date | null {
  if (!lastInboundAt) return null;
  const closesAt = lastInboundAt.getTime() + WHATSAPP_REPLY_WINDOW_MS;
  const asks = sentWhatsAppReplies.filter((sentAt) => sentAt.getTime() >= closesAt);
  if (asks.length === 0) return null;
  return new Date(Math.max(...asks.map((sentAt) => sentAt.getTime())));
}

/** Bound a body to what the row keeps, marking the cut. */
export function truncateInboundBody(body: string): string {
  const trimmed = body.replace(/\r\n/g, "\n").trim();
  return trimmed.length <= INBOUND_BODY_MAX_LENGTH
    ? trimmed
    : `${trimmed.slice(0, INBOUND_BODY_MAX_LENGTH - 1).trimEnd()}…`;
}

/** The SES `MessageId` an `In-Reply-To` header names (the local part of `<id@…amazonses.com>`), or null. */
export function sesMessageIdFromHeader(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = header.match(/<([^<>@\s]+)@[^<>@\s]*amazonses\.com>/i);
  return match?.[1] ?? null;
}

/** The fragment one inbound message answers to on the diver's record; shared by the link and the target. */
export function inboxMessageAnchor(messageId: string): string {
  return `message-${messageId}`;
}
