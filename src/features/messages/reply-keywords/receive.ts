import type { AppDb } from "@/db/client";
import { findUnansweredDelivery, recordInboundMessage } from "@/db/messages/inbound-messages";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import {
  type HandleReplyKeywordInput,
  handleInboundReplyKeyword,
  type ReplyKeywordOutcome,
} from "./store";

type ReceivedMessage =
  | { status: "recorded"; id: string; personId: string | null; outcome: ReplyKeywordOutcome }
  /** Filed by an earlier delivery that failed before acting; this one acted. */
  | { status: "finished"; id: string; outcome: ReplyKeywordOutcome }
  | { status: "duplicate" | "invalid_address" };

const NOTHING_DONE: ReadonlySet<ReplyKeywordOutcome> = new Set([
  "already_handled",
  "not_a_keyword",
  "unknown_sender",
  "rate_limited",
]);

/**
 * **The one door for a diver's message**: file it, then do what its keyword asks. The filing stands
 * alone so a keyword that keeps failing still reaches the inbox. A retry within the hour finishes it,
 * unless the diver has written again or been checked in since.
 */
export async function receiveInboundMessage(
  db: AppDb,
  message: Parameters<typeof recordInboundMessage>[1],
  options: Pick<HandleReplyKeywordInput, "now" | "provider" | "sms"> = {},
): Promise<ReceivedMessage> {
  const act = (inboundMessageId: string, repeat: { repeated?: true } = {}) =>
    handleInboundReplyKeyword(db, {
      shopId: message.shopId,
      inboundMessageId,
      ...repeat,
      ...options,
    });
  const filed = await recordInboundMessage(db, message);
  if (filed.status === "invalid_address") return filed;
  if (filed.status === "recorded") return { ...filed, outcome: await act(filed.id) };
  const { shopId, channel, providerMessageId } = message;
  const since = new Date((options.now ?? nowDate()).getTime() - HOUR_MS);
  const id = await findUnansweredDelivery(db, { shopId, channel, providerMessageId, since });
  if (!id) return { status: "duplicate" };
  const outcome = await act(id, { repeated: true });
  return NOTHING_DONE.has(outcome) ? { status: "duplicate" } : { status: "finished", id, outcome };
}
