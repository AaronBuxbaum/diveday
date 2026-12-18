import { INTEREST_REPLY_MAX } from "@/lib/bookings/interest-reply-limit";
import { toE164 } from "@/lib/people/phone";

/** E.164 as SNS dials it: a `+`, no leading zero, seven to fifteen digits. */
const DIALABLE = /^\+[1-9]\d{6,14}$/;

/** Answering a date request from DiveDay. The rules live here so the form and the writer cannot disagree about whether and how a reply can go. */

/** A reply closes the lead and Reopen opens it, so without a cap one lead could be texted without end. */
export const INTEREST_REPLY_DAILY_CAP = 3;

export type InterestReplyRoute = { channel: "email"; to: string } | { channel: "text"; to: string };

/** Email when an address was left; otherwise a text only to a number that reads as E.164 for the shop's country (`toE164`): a guessed number reaches a stranger. Null leaves the `mailto:`/`tel:` link. */
export function interestReplyRoute(
  contact: { email: string | null; phone: string | null },
  shopCountry: string | null | undefined,
): InterestReplyRoute | null {
  const email = contact.email?.trim();
  if (email) return { channel: "email", to: email };
  const phone = toE164(contact.phone, shopCountry);
  return phone && DIALABLE.test(phone) ? { channel: "text", to: phone } : null;
}

export type InterestReplyProblem = "empty" | "too_long";

export function normalizeInterestReply(body: string): string {
  return body.replace(/\r\n?/g, "\n").trim();
}

export function interestReplyProblem(body: string): InterestReplyProblem | null {
  const normalized = normalizeInterestReply(body);
  if (normalized.length === 0) return "empty";
  if (normalized.length > INTEREST_REPLY_MAX) return "too_long";
  return null;
}

/** WhatsApp template parameters refuse a newline. */
export function foldInterestReplyForText(body: string): string {
  return body.replace(/\s+/g, " ").trim();
}
