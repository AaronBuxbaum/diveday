import type { AppDb } from "@/db/client";
import {
  countUnansweredMessages,
  deleteStrangerInboundMessage,
  findUnansweredDelivery,
  getPendingMoveAsk,
  hasMoveAsk,
  lastInboundAt,
  matchPersonByAddress,
  personThread,
  recordInboundMessage,
  recordMoveAsk,
  recordStaffReply,
} from "@/db/messages/inbound-messages";
import { sendStaffReply, sendWhatsAppReopen } from "@/db/messages/staff-reply";
import {
  claimWhatsAppNumber,
  connectShopWhatsAppAccount,
  disconnectShopWhatsAppAccount,
  getShopWhatsAppAccount,
  getShopWhatsAppRegistration,
  markShopWhatsAppVerified,
  shopPublicWhatsAppNumber,
} from "@/db/messages/whatsapp-accounts";
import { fakeEmail } from "@/test/fakes";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

const EMAIL = "marlin.vance@example.com";
const PHONE = "+13058624719";
const NUMBER_ID = "109876543210";

export const connection = (shopId: string) => ({
  shopId,
  phoneNumberId: NUMBER_ID,
  accessToken: "swept-token",
  templateName: "shop_update",
  templateLanguage: "en_US",
  displayPhoneNumber: PHONE,
  wabaId: "waba_swept",
});

async function inbox(db: AppDb, a: ShopA) {
  const diver = await insertPerson(db, a.shopId, {
    fullName: "Marlin Vance",
    email: EMAIL,
    phone: PHONE,
  });
  const trip = await insertTrip(db, a.shopId, { title: "Inbox reef", startsAt: a.startsAt });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  const write = async (
    channel: "email" | "whatsapp",
    fromAddress: string,
    providerMessageId: string,
  ) => {
    const filed = await recordInboundMessage(db, {
      shopId: a.shopId,
      channel,
      fromAddress,
      body: "Can we talk?",
      receivedAt: new Date(a.now.getTime() - 48 * 3_600_000),
      providerMessageId,
      senderAuthenticated: true,
    });
    if (filed.status !== "recorded") throw new Error(`not filed: ${filed.status}`);
    return filed.id;
  };
  const emailId = await write("email", EMAIL, "swept-email");
  const whatsappId = await write("whatsapp", PHONE, "swept-whatsapp");
  const strangerId = await write("email", "stranger@example.com", "swept-stranger");
  await recordMoveAsk(db, { shopId: a.shopId, bookingId: booking.id, now: a.now });
  await connectShopWhatsAppAccount(db, connection(a.shopId));
  return { personId: diver.id, bookingId: booking.id, emailId, whatsappId, strangerId };
}

const accepted: typeof fetch = async () =>
  Response.json({ messages: [{ id: "wamid.swept" }] }, { status: 200 });

export const MESSAGES_INBOX_SCENES: readonly Scene[] = [
  scene(inbox, ({ shopId, staffId, now }, sent) => [
    call(getPendingMoveAsk, { shopId, bookingId: sent.bookingId }),
    call(hasMoveAsk, { shopId, bookingId: sent.bookingId }),
    call(countUnansweredMessages, shopId),
    call(findUnansweredDelivery, {
      shopId,
      channel: "email",
      providerMessageId: "swept-email",
      since: new Date(now.getTime() - 72 * 3_600_000),
    }),
    call(personThread, shopId, sent.personId),
    call(lastInboundAt, shopId, sent.personId, "whatsapp"),
    call(deleteStrangerInboundMessage, shopId, sent.strangerId),
    call(matchPersonByAddress, shopId, "email", EMAIL),
    call(recordInboundMessage, {
      shopId,
      channel: "email",
      fromAddress: EMAIL,
      body: "Following up",
      receivedAt: now,
      providerMessageId: "swept-follow-up",
      senderAuthenticated: true,
    }),
    call(recordStaffReply, {
      shopId,
      personId: sent.personId,
      inboundMessageId: sent.emailId,
      channel: "email",
      toAddress: EMAIL,
      body: "Of course",
      locale: "en-US",
      sentByPersonId: staffId,
      delivery: { status: "sent", providerMessageId: "swept-reply" },
    }),
    call(sendStaffReply, {
      shopId,
      personId: sent.personId,
      messageId: sent.emailId,
      body: "Of course",
      sentByPersonId: staffId,
      provider: fakeEmail().provider,
    }),
    call(sendWhatsAppReopen, {
      shopId,
      personId: sent.personId,
      messageId: sent.whatsappId,
      message: "answer_ready",
      sentByPersonId: staffId,
      whatsApp: { fetchImpl: accepted },
    }),
    call(getShopWhatsAppAccount, shopId),
    call(shopPublicWhatsAppNumber, shopId),
    call(getShopWhatsAppRegistration, shopId),
    call(markShopWhatsAppVerified, shopId),
    call(disconnectShopWhatsAppAccount, shopId),
    call(connectShopWhatsAppAccount, connection(shopId)),
    call(
      claimWhatsAppNumber,
      { shopId, wabaId: "waba_swept", phoneNumberId: NUMBER_ID },
      async () => "claimed",
    ),
  ]),
];
