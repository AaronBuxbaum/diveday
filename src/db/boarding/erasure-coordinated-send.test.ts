import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/db/accounts/auth";
import type { DbExecutor } from "@/db/client";
import { scopedSendActor, withSendActor } from "@/db/messages/send-actor";
import { bookings, peopleWithRemoved } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import "@/test/harness";
import { insertBooking, insertPerson, insertShop, insertStaff, insertTrip } from "@/test/rows";
import { staffSession } from "@/test/staff-session";
import {
  withErasureCoordinatedBookingSend,
  withErasureCoordinatedPersonSend,
} from "./erasure-coordinated-send";

const ctx = fileScopedShopContext();
const NOBODY = "00000000-0000-4000-8000-000000000001";
const EMAIL = "ana.erasure@example.com";
const PHONE = "+13055550142";
const at = { shopId: "", tripId: "", personId: "", bookingId: "" };

beforeEach(async () => {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const person = await insertPerson(db, shop.id, {
    fullName: "Ana Diver",
    email: EMAIL,
    phone: PHONE,
  });
  const seat = await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: person.id });
  Object.assign(at, {
    shopId: shop.id,
    tripId: trip.id,
    personId: person.id,
    bookingId: seat.id,
  } satisfies typeof at);
});

type BookingSend = Parameters<typeof withErasureCoordinatedBookingSend>[1];
type PersonSend = Parameters<typeof withErasureCoordinatedPersonSend>[1];

async function toSeat(over: Partial<BookingSend> = {}, db: DbExecutor = ctx.db) {
  const send = vi.fn(async () => "sent");
  const answer = await withErasureCoordinatedBookingSend(
    db,
    { shopId: at.shopId, bookingId: at.bookingId, expectedPersonId: at.personId, ...over },
    send,
  );
  expect(send).toHaveBeenCalledTimes(answer === null ? 0 : 1);
  return answer;
}
async function toPerson(over: Partial<PersonSend> = {}, db: DbExecutor = ctx.db) {
  const send = vi.fn(async () => "sent");
  const answer = await withErasureCoordinatedPersonSend(
    db,
    { shopId: at.shopId, personId: at.personId, ...over },
    send,
  );
  expect(send).toHaveBeenCalledTimes(answer === null ? 0 : 1);
  return answer;
}

const setPerson = (values: Partial<typeof peopleWithRemoved.$inferInsert>) =>
  ctx.db.update(peopleWithRemoved).set(values).where(eq(peopleWithRemoved.id, at.personId));
const setSeat = (values: Partial<typeof bookings.$inferInsert>) =>
  ctx.db.update(bookings).set(values).where(eq(bookings.id, at.bookingId));

describe("a message about a seat", () => {
  it("goes out when nothing about it has changed", async () => {
    expect(await toSeat()).toBe("sent");
    expect(
      await toSeat({ expectedTripId: at.tripId, expectedEmail: EMAIL, expectedPhone: PHONE }),
    ).toBe("sent");
  });

  it("goes out inside the caller's own transaction", async () => {
    expect(await ctx.db.transaction((tx) => toSeat({}, tx))).toBe("sent");
  });

  it("is dropped when the seat, the person, the trip or the address is not the one it was written for", async () => {
    expect(await toSeat({ bookingId: NOBODY })).toBeNull();
    expect(await toSeat({ expectedPersonId: NOBODY })).toBeNull();
    expect(await toSeat({ expectedPersonId: null })).toBeNull();
    expect(await toSeat({ expectedTripId: NOBODY })).toBeNull();
    expect(await toSeat({ expectedEmail: "old@example.com" })).toBeNull();
    expect(await toSeat({ expectedEmail: null })).toBeNull();
    expect(await toSeat({ expectedPhone: "+13055550199" })).toBeNull();
    expect(await toSeat({ expectedPhone: null })).toBeNull();
  });

  it("goes to the shared inbox the seat was booked from", async () => {
    await setPerson({ email: null });
    await setSeat({ deliveryEmail: "family@example.com" });
    expect(await toSeat({ expectedEmail: "family@example.com" })).toBe("sent");
    expect(await toSeat({ expectedEmail: null })).toBeNull();
  });

  it("is dropped for a cancelled seat unless it is about the cancellation", async () => {
    await setSeat({ status: "cancelled" });
    expect(await toSeat()).toBeNull();
    expect(await toSeat({ allowCancelled: false })).toBeNull();
    expect(await toSeat({ allowCancelled: true })).toBe("sent");
    expect(await toSeat({ allowCancelled: true, expectedTripId: at.tripId })).toBe("sent");
  });

  it("holds the shop's own details still when it repeats them", async () => {
    expect(await toSeat({ shopMaterialFence: true })).toBe("sent");
    expect(await toSeat({ shopMaterialFence: true, shopId: NOBODY })).toBeNull();
    expect(await toSeat({ shopId: NOBODY })).toBeNull();
  });

  it("goes out under the trip's revision fence, with or without a trip to fence", async () => {
    expect(await toSeat({ tripRevisionFence: true, expectedTripId: at.tripId })).toBe("sent");
    expect(await toSeat({ tripRevisionFence: true })).toBe("sent");
  });
});

describe("what a send holds while it goes out", () => {
  const fences = async (tx: DbExecutor) => {
    const { rows } = await tx.execute<{ evidence: boolean; revision: boolean }>(sql`
      select bool_or(classid::bigint = (hashtext('boarding_certification_evidence')::bigint & 4294967295)) as evidence,
        bool_or(classid::bigint = (hashtext('trip_revision_notification')::bigint & 4294967295)) as revision
      from pg_locks where locktype = 'advisory'`);
    return rows[0];
  };

  it("keeps erasure out, and a reschedule too when it speaks of the trip's times", async () => {
    const seat = { shopId: at.shopId, bookingId: at.bookingId, expectedPersonId: at.personId };
    const unfenced = { ...seat, expectedTripId: at.tripId };
    expect(await withErasureCoordinatedBookingSend(ctx.db, unfenced, fences)).toEqual({
      evidence: true,
      revision: false,
    });
    const fenced = { ...unfenced, tripRevisionFence: true };
    expect(await withErasureCoordinatedBookingSend(ctx.db, fenced, fences)).toEqual({
      evidence: true,
      revision: true,
    });
  });

  it("keeps erasure out of a message to a person", async () => {
    const person = { shopId: at.shopId, personId: at.personId };
    expect(await withErasureCoordinatedPersonSend(ctx.db, person, fences)).toEqual({
      evidence: true,
      revision: false,
    });
  });
});

describe("a message to a person", () => {
  it("goes out when nothing about them has changed, inside a transaction or not", async () => {
    expect(await toPerson()).toBe("sent");
    expect(await toPerson({ expectedEmail: EMAIL, expectedPhone: PHONE })).toBe("sent");
    expect(await ctx.db.transaction((tx) => toPerson({}, tx))).toBe("sent");
  });

  it("is dropped when they are another shop's or their address is not the one expected", async () => {
    expect(await toPerson({ personId: NOBODY })).toBeNull();
    expect(await toPerson({ shopId: NOBODY })).toBeNull();
    expect(await toPerson({ expectedEmail: "old@example.com" })).toBeNull();
    expect(await toPerson({ expectedEmail: null })).toBeNull();
    expect(await toPerson({ expectedPhone: "+13055550199" })).toBeNull();
    expect(await toPerson({ expectedPhone: null })).toBeNull();
  });
});

describe("somebody who is no longer on the shop's books", () => {
  it.each([
    ["erased", () => ({ anonymizedAt: nowDate(), deletedAt: nowDate() })],
    ["deleted", () => ({ deletedAt: nowDate() })],
  ])("is sent nothing once %s", async (_word, gone) => {
    await setPerson(gone());
    expect(await toSeat()).toBeNull();
    expect(await toPerson()).toBeNull();
  });

  it("is sent nothing once merged into another record", async () => {
    const survivor = await insertPerson(ctx.db, at.shopId, { fullName: "Ana Survivor" });
    await setPerson({
      mergedIntoPersonId: survivor.id,
      mergedAt: nowDate(),
      mergedByPersonId: survivor.id,
      deletedAt: nowDate(),
    });
    expect(await toSeat()).toBeNull();
    expect(await toPerson()).toBeNull();
  });
});

describe("who a message is sent by", () => {
  const sender = async () => ({ by: scopedSendActor() });

  it("is the signed-in staffer, or whoever the caller already named", async () => {
    // Not the file's own database: every test there already runs inside a transaction.
    const db = await unseededTestDb();
    const shop = await insertShop(db);
    const trip = await insertTrip(db, shop.id);
    const staffer = await insertStaff(db, shop.id, ["owner"]);
    const booked = await insertBooking(db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: staffer.id,
    });
    const seat = { shopId: shop.id, bookingId: booked.id, expectedPersonId: staffer.id };
    const person = { shopId: shop.id, personId: staffer.id };
    vi.mocked(auth).mockResolvedValue(
      staffSession({ ...person, shopSlug: shop.slug, roles: ["owner"] }),
    );
    expect(await withErasureCoordinatedBookingSend(db, seat, sender)).toEqual({ by: person });
    expect(await withErasureCoordinatedPersonSend(db, person, sender)).toEqual({ by: person });

    const named = { personId: NOBODY, shopId: shop.id };
    expect(
      await withSendActor(named, () => withErasureCoordinatedBookingSend(db, seat, sender)),
    ).toEqual({ by: named });
    expect(
      await withSendActor(null, () => withErasureCoordinatedPersonSend(db, person, sender)),
    ).toEqual({ by: null });
  });

  it("is only whom the caller named inside a transaction, where the session cannot be read", async () => {
    vi.mocked(auth).mockClear();
    const inside = await withErasureCoordinatedBookingSend(
      ctx.db,
      { shopId: at.shopId, bookingId: at.bookingId, expectedPersonId: at.personId },
      sender,
    );
    expect(inside).toEqual({ by: null });
    const named = { personId: NOBODY, shopId: at.shopId };
    expect(
      await withSendActor(named, () =>
        withErasureCoordinatedPersonSend(
          ctx.db,
          { shopId: at.shopId, personId: at.personId },
          sender,
        ),
      ),
    ).toEqual({ by: named });
    expect(auth).not.toHaveBeenCalled();
  });
});
