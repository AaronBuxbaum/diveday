/** reply-keywords public contract. Internals are imported only within this module. */

export { receiveInboundMessage } from "./receive";
export { CONFIRMATION_WINDOW_MS, parseReplyKeyword } from "./rules";

export type { ReplyKeywordOutcome } from "./store";
