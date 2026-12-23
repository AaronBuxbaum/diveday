import type { ThreadEntry } from "@/db/messages/inbound-messages";

type InboundMessage = Extract<ThreadEntry, { direction: "inbound" }>["message"];
type StaffReply = Extract<ThreadEntry, { direction: "outbound" }>["reply"];

const MADE_AT = new Date("2026-06-01T12:00:00Z");

export function anInboundMessage(overrides: Partial<InboundMessage> = {}): InboundMessage {
  return {
    id: "inbound-1",
    shopId: "shop-1",
    personId: "person-1",
    channel: "email",
    fromAddress: "priya.sharma@example.com",
    subject: null,
    body: "Is there room on Saturday?",
    mediaCount: 0,
    receivedAt: MADE_AT,
    threadSeq: 1,
    answeredAt: null,
    providerMessageId: "ses-1",
    emailMessageId: null,
    inReplyToDeliveryId: null,
    keywordIntent: null,
    bookingId: null,
    senderAuthenticated: false,
    spamFlagged: false,
    assistIntent: null,
    assistUrgent: null,
    assistLanguage: null,
    assistTranslation: null,
    assistTranslatedTo: null,
    assistedAt: null,
    deletedAt: null,
    createdAt: MADE_AT,
    ...overrides,
  };
}

export function aStaffReply(overrides: Partial<StaffReply> = {}): StaffReply {
  return {
    id: "reply-1",
    shopId: "shop-1",
    personId: "person-1",
    inboundMessageId: "inbound-1",
    channel: "email",
    toAddress: "priya.sharma@example.com",
    body: "You’re on the 1pm boat now.",
    locale: "en-US",
    sentByPersonId: "person-2",
    status: "sent",
    providerMessageId: "ses-2",
    sendErrorCode: null,
    sendError: null,
    sentAt: MADE_AT,
    threadSeq: 2,
    deletedAt: null,
    createdAt: MADE_AT,
    ...overrides,
  };
}
