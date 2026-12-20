/** reply-keywords public contract. Internals are imported only within this module. */

export { CONFIRMATION_WINDOW_MS, parseReplyKeyword } from "./rules";

export { handleInboundReplyKeyword, type ReplyKeywordOutcome } from "./store";
