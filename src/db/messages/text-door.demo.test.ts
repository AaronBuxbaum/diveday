import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { peopleWithRemoved, staffReplies, tripsWithDeleted } from "@/db/schema";
import { sendConditionsNotices } from "@/db/trips/conditions-notices";
import { sendDepartureNote } from "@/db/trips/departure-notes";
import { createTrip } from "@/db/trips/trips";
import { issueAndDeliverWaiver } from "@/db/waivers/waiver-issue";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { recordInboundMessage } from "./inbound-messages";
import { sendStaffReply, sendWhatsAppReopen } from "./staff-reply";
import { connectShopWhatsAppAccount } from "./whatsapp-accounts";

const texted = vi.hoisted((): string[] => []);
vi.mock("@/lib/messages/notifications/sms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/messages/notifications/sms")>()),
  smsProviderFromEnvironment: () => ({
    configured: true,
    async send(message: { to: string }) {
      texted.push(message.to);
      return { status: "sent", providerMessageId: `SM_${texted.length}` };
    },
  }),
}));

const PHONE = "+13055550661";
const HOUR = 60 * 60 * 1000;
const ctx = fileScopedShopContext();

beforeEach(() => {
  texted.length = 0;
  vi.stubEnv("APP_HOST", "https://diveday.example");
});

async function phoneOnlySeat() {
  const { db, shop } = ctx;
  const startsAt = new Date(nowDate().getTime() + 30 * HOUR);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Door Two-Tank",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("trip not created");
  const seat = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Dora Door",
    phone: PHONE,
  });
  if (!seat.ok) throw new Error(`seat refused: ${seat.reason}`);
  const [person] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.fullName, "Dora Door"));
  if (!person) throw new Error("diver missing");
  return { db, shop, trip, bookingId: seat.bookingId, personId: person.id };
}

type Seat = Awaited<ReturnType<typeof phoneOnlySeat>>;

async function inbound({ db, shop, personId }: Seat, channel: "sms" | "whatsapp", hoursAgo = 0) {
  const message = await recordInboundMessage(db, {
    senderAuthenticated: true,
    shopId: shop.id,
    channel,
    fromAddress: PHONE,
    body: "C",
    receivedAt: new Date(nowDate().getTime() - hoursAgo * HOUR),
    providerMessageId: `door-${channel}`,
  });
  if (message.status !== "recorded") throw new Error(`message ${message.status}`);
  return { shopId: shop.id, personId, messageId: message.id };
}

const textRelease = ({ db, shop, bookingId }: Seat) =>
  issueAndDeliverWaiver(db, shop.id, bookingId, { channel: "sms" });

async function callOnHold({ db, shop, trip }: Seat) {
  await db
    .update(tripsWithDeleted)
    .set({ conditionsHold: true })
    .where(eq(tripsWithDeleted.id, trip.id));
  return sendConditionsNotices(
    db,
    shop.id,
    {
      kind: "conditions_notice",
      tripId: trip.id,
      call: "hold",
      calledAt: nowDate().toISOString(),
    },
    { provider: fakeEmail().provider },
  );
}

const note = ({ db, shop, trip }: Seat) =>
  sendDepartureNote(db, {
    shopId: shop.id,
    tripId: trip.id,
    body: "Marina lot closed.",
    actorPersonId: null,
  });

async function keywordAnswer(seat: Seat) {
  return sendStaffReply(seat.db, {
    ...(await inbound(seat, "sms")),
    body: "You are confirmed.",
    sentByPersonId: null,
  });
}

describe.each([
  ["a release by text", textRelease],
  ["a conditions call", callOnHold],
  ["a departure note", note],
  ["a keyword answer", keywordAnswer],
])("%s", (_name, send) => {
  it("texts nobody from a demo shop", async () => {
    await send(await phoneOnlySeat());
    expect(texted).toEqual([]);
  });

  it("still goes from a real shop", async () => {
    const seat = await phoneOnlySeat();
    await seat.db.execute(sql`update shops set is_demo = false where id = ${seat.shop.id}`);
    await send(seat);
    expect(texted).toEqual([PHONE]);
  });
});

describe("what a demo shop's withheld text leaves behind", () => {
  it("tells staff the release did not go", async () => {
    expect(await textRelease(await phoneOnlySeat())).toMatchObject({
      ok: true,
      delivery: "failed",
    });
  });

  it("records the answer as held, under the code a demo shop's email has", async () => {
    const seat = await phoneOnlySeat();
    expect(await keywordAnswer(seat)).toMatchObject({ status: "failed", reason: "send_failed" });
    expect(
      await seat.db
        .select({ status: staffReplies.status, code: staffReplies.sendErrorCode })
        .from(staffReplies)
        .where(eq(staffReplies.personId, seat.personId)),
    ).toEqual([{ status: "failed", code: "demo_shop_held" }]);
  });
});

describe("a demo shop's own WhatsApp", () => {
  it("sends neither a typed reply nor the ask to write back", async () => {
    const seat = await phoneOnlySeat();
    const key = randomBytes(32);
    const connected = await connectShopWhatsAppAccount(
      seat.db,
      {
        shopId: seat.shop.id,
        phoneNumberId: "1234567890",
        accessToken: "EAAG-shop-access-token",
        templateName: "diveday_courtesy_update",
        templateLanguage: "en_US",
      },
      { key },
    );
    expect(connected.status).toBe("connected");
    const fetchImpl = vi.fn(async () => Response.json({ messages: [{ id: "wamid.1" }] }));
    const whatsApp = { key, fetchImpl };
    const message = await inbound(seat, "whatsapp", 30);
    const reopened = await sendWhatsAppReopen(seat.db, {
      ...message,
      message: "answer_ready",
      sentByPersonId: seat.personId,
      now: nowDate(),
      whatsApp,
    });
    expect(reopened.status).toBe("failed");
    const typed = await sendStaffReply(seat.db, {
      ...message,
      body: "See you Saturday.",
      sentByPersonId: seat.personId,
      now: new Date(nowDate().getTime() - 29 * HOUR),
      whatsApp,
    });
    expect(typed).toMatchObject({ status: "failed", channel: "whatsapp" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
