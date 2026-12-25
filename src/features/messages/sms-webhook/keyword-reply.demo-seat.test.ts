import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { inboundMessages } from "@/db/schema";
import { DAY_MS, HOUR_MS } from "@/lib/time/clock";
import { unseededTestDb } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { insertBooking, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { handleSmsKeyword } from "./keyword-reply";

const PHONE = "+13055550909";
const NOW = new Date(Date.UTC(2026, 9, 7, 12));

async function seatAt(
  db: Awaited<ReturnType<typeof unseededTestDb>>,
  isDemo: boolean,
  inDays: number,
) {
  const shop = await insertShop(db, { isDemo });
  const startsAt = new Date(NOW.getTime() + inDays * DAY_MS);
  const trip = await insertTrip(db, shop.id, {
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
  });
  const diver = await insertPerson(db, shop.id, { phone: PHONE });
  await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: diver.id });
  return shop;
}

it.each([
  ["no demo seat", false],
  ["a sooner seat someone typed into a demo shop", true],
])("answers a C about the real shop's seat, with %s", async (_name, demoSeat) => {
  const db = await unseededTestDb();
  const real = await seatAt(db, false, 3);
  if (demoSeat) await seatAt(db, true, 1);
  const sms = fakeSms();

  await handleSmsKeyword(
    db,
    { phone: PHONE, body: "C", receivedAt: NOW, providerMessageId: "sns-demo-seat" },
    { now: NOW, sms: sms.provider },
  );

  const filed = await db
    .select({ id: inboundMessages.id })
    .from(inboundMessages)
    .where(and(eq(inboundMessages.shopId, real.id), eq(inboundMessages.body, "C")));
  expect({ answers: sms.sent.length, filedAtRealShop: filed.length }).toEqual({
    answers: 1,
    filedAtRealShop: 1,
  });
});
