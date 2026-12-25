import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { markPhoneRunningLate } from "@/features/boarding/running-late";
import { HOUR_MS } from "@/lib/time/clock";
import { unseededTestDb } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { insertBooking, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { answerLateByText } from "./late-answer";

const PHONE = "+13055550909";
const NOW = new Date(Date.UTC(2026, 9, 7, 12));

async function seatAt(
  db: Awaited<ReturnType<typeof unseededTestDb>>,
  isDemo: boolean,
  inHours: number,
) {
  const shop = await insertShop(db, { isDemo });
  const startsAt = new Date(NOW.getTime() + inHours * HOUR_MS);
  const trip = await insertTrip(db, shop.id, {
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
  });
  const diver = await insertPerson(db, shop.id, { phone: PHONE });
  const seat = await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: diver.id });
  return { shop, seat };
}

it.each([false, true])(
  "a LATE reaches the real boat and is answered (a sooner demo seat: %s)",
  async (demo) => {
    const db = await unseededTestDb();
    const real = await seatAt(db, false, 2);
    if (demo) await seatAt(db, true, 1);
    const outcome = await markPhoneRunningLate(db, { phone: PHONE, now: NOW });
    const sms = fakeSms();
    const answer = await answerLateByText(db, { phone: PHONE, outcome }, sms.provider);
    const [row] = await db.select().from(bookings).where(eq(bookings.id, real.seat.id));
    expect({ answer, late: row?.runningLateAt != null }).toEqual({
      answer: "answered",
      late: true,
    });
  },
);
