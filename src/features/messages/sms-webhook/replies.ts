import { z } from "zod";
import { parseReplyKeyword } from "@/features/messages/reply-keywords";
import { smsRecipient } from "@/lib/messages/notifications/index";

/**
 * Replies to DiveDay's texting number (ADR 20261007-sms-stop-and-help).
 *
 * SMS stays one-way for conversation: nothing a diver writes back reaches a
 * shop (ADR 20260907-two-way-inbox, decision 7). The number is still two-way
 * for one reason, the carriers' keywords. AWS End User Messaging answers HELP
 * and STOP itself from the replies configured on the number, then forwards
 * every inbound message to the same SNS topic as the delivery receipts, and
 * this module reads the two words that change what DiveDay may send.
 *
 * HELP needs nothing from the app: the answer is AWS's to send, and it is the
 * same for every diver.
 *
 * One more word is read, and it is not a carrier's: `LATE`, which the
 * day-before text teaches. It tells the arrivals list a diver is on the way
 * and behind and gates nothing, so it is the one thing a reply here may say to
 * a shop (`markPhoneRunningLate`); the diver hears back (`answerLateByText`). The token list is
 * the reply keywords' own, so WhatsApp and SMS accept the same words.
 */

/**
 * The opt-out words US carriers require a sender to honor (CTIA Messaging
 * Principles), plus the opt-in words that undo them. Matched against the whole
 * reply, not its first word, so "Stop by the shop at 7?" is not an opt-out.
 */
const STOP_WORDS = new Set([
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
  "OPTOUT",
  "REVOKE",
]);
const START_WORDS = new Set(["START", "UNSTOP"]);

/** The JSON AWS End User Messaging publishes for each inbound text. */
const inboundSchema = z.object({
  originationNumber: z.string().min(1),
  messageBody: z.string(),
  /** The number the diver texted: DiveDay's sender, which may one day be a shop's own. */
  destinationNumber: z.string().min(1).optional(),
});

export type SmsReply =
  /** `cancelWord`: the diver wrote CANCEL (or CANCELAR), most likely about a seat (notifications-09). */
  | { kind: "stop"; phone: string; cancelWord?: string }
  | { kind: "cancel_asked"; phone: string; cancelWord: string }
  | { kind: "start"; phone: string }
  | { kind: "late"; phone: string; destinationNumber: string | null }
  | { kind: "ignored" };

/**
 * Read one SNS message body. Anything that is not an inbound text, including
 * a delivery receipt arriving on the same topic, is `ignored`, never a throw:
 * SNS retries a non-2xx, and one odd message must not buy endless redelivery.
 */
export function parseSmsReply(raw: string): SmsReply {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return { kind: "ignored" };
  }
  const inbound = inboundSchema.safeParse(parsedJson);
  if (!inbound.success) return { kind: "ignored" };

  const phone = smsRecipient(inbound.data.originationNumber);
  if (!phone) return { kind: "ignored" };
  const word = inbound.data.messageBody
    .trim()
    .replace(/[\s.!]+$/u, "")
    .toUpperCase();
  if (word === "CANCEL") return { kind: "stop", phone, cancelWord: word };
  if (STOP_WORDS.has(word)) return { kind: "stop", phone };
  // Spanish for cancel: not a carrier opt-out word, so texts go on, and the
  // seat is still the shop's to hear about.
  if (word === "CANCELAR") return { kind: "cancel_asked", phone, cancelWord: word };
  if (START_WORDS.has(word)) return { kind: "start", phone };
  const keyword = parseReplyKeyword(inbound.data.messageBody);
  if (keyword.kind === "intent" && keyword.intent === "late")
    return {
      kind: "late",
      phone,
      destinationNumber: inbound.data.destinationNumber
        ? (smsRecipient(inbound.data.destinationNumber) ?? null)
        : null,
    };
  return { kind: "ignored" };
}
