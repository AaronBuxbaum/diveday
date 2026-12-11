// @vitest-environment node
import { and, eq, isNull, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { createBooking, splitBookingIdentity } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { listTripActivity, pagedDiverActivity } from "@/db/platform/operations";
import { recordFlySafeTold, sendFlySafeCorrections } from "@/db/safety/fly-safe-correction";
import {
  bookings,
  lostItems,
  notificationSendQueue,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { issueWaiverRequest } from "@/db/waivers/waivers";
import { recordLostItem, tellLostItemOwner } from "@/features/day/lost-items/store";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { draftsOf, halfTypedDrafts } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { diverSignatureFields } from "@/test/waiver-signature";
import { otherSameNamePeople, repointHeldBooking } from "./identity-repoint";

// One seeded database for the file and a rolled-back transaction per test.
const ctx = fileScopedShopContext();

/**
 * **"It's another diver on file"** (option a):
 * a seat held because the shop holds two divers with one name is re-pointed
 * to the other record and **stays held**. Identity and personal data, so the
 * failure paths lead.
 */

let seq = 0;

async function person(db: AppDb, shopId: string, fullName: string) {
  seq += 1;
  const [row] = await db
    .insert(peopleWithRemoved)
    .values({ shopId, fullName, email: `namesake-${seq}@example.com` })
    .returning({ id: peopleWithRemoved.id });
  if (!row) throw new Error("person insert failed");
  return row.id;
}

/** Two Alex Kims, and a seat held on the first under the same-name reason. */
async function namesakes(name = "Alex Kim") {
  const { db, shop } = ctx;
  const first = await person(db, shop.id, name);
  const second = await person(db, shop.id, ` ${name.toLowerCase()} `);
  const trips = await upcomingTripsWithCounts(db, shop.id, nowDate());
  const [trip, other] = trips.filter((row) => !row.courseId);
  if (!trip || !other) throw new Error("expected two seeded charters");
  const [owner] = await db
    .select({ email: peopleWithRemoved.email })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.id, first));
  const booked = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: name,
    email: owner?.email ?? "",
  });
  if (!booked.ok || booked.personId !== first) throw new Error("seat not on the first namesake");
  await db
    .update(bookings)
    .set({
      identityUnconfirmedAt: nowDate(),
      identityBookedAs: name,
    })
    .where(eq(bookings.id, booked.bookingId));
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("staff missing");
  return { db, shop, trip, other, first, second, bookingId: booked.bookingId, staff: staff.person };
}

describe("otherSameNamePeople", () => {
  it("offers the shop's other live namesakes, by name, only for the same-name reason", async () => {
    const { db, shop, first, second, bookingId } = await namesakes();
    const removed = await person(db, shop.id, "Alex Kim");
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, removed));

    const offered = await otherSameNamePeople(db, shop.id, [
      { bookingId, personId: first, bookedAs: "Alex Kim" },
      // Booked as someone else entirely: the shared-email reason, not this one.
      { bookingId: "other-seat", personId: first, bookedAs: "Sam Kim" },
    ]);
    expect(offered.get(bookingId)).toEqual([{ personId: second, fullName: " alex kim " }]);
    expect(offered.has("other-seat")).toBe(false);
  });
});

describe("repointHeldBooking", () => {
  it("drops an older queued correction whose outbox row has no booking id", async () => {
    const { db, shop, trip, second, bookingId, staff } = await namesakes();
    await recordFlySafeTold(db, {
      shopId: shop.id,
      bookingId,
      hours: 18,
      recipientEmail: "original@example.com",
    });
    await db
      .update(tripsWithDeleted)
      .set({ exceedsNoDecoLimits: true })
      .where(eq(tripsWithDeleted.id, trip.id));
    await sendFlySafeCorrections(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId,
      emailProvider: fakeEmail({ status: "failed", retryable: true }).provider,
    });
    await db
      .update(notificationSendQueue)
      .set({ bookingId: null, idempotencyKey: `fly-safe-correction/${bookingId}` })
      .where(eq(notificationSendQueue.shopId, shop.id));
    await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
    });
    expect(
      await db
        .select()
        .from(notificationSendQueue)
        .where(eq(notificationSendQueue.shopId, shop.id)),
    ).toHaveLength(0);
  });

  it("drops a queued flying correction when its held seat changes identity", async () => {
    const { db, shop, trip, second, bookingId, staff } = await namesakes();
    await recordFlySafeTold(db, {
      shopId: shop.id,
      bookingId,
      hours: 18,
      recipientEmail: "original@example.com",
    });
    await db
      .update(tripsWithDeleted)
      .set({ exceedsNoDecoLimits: true })
      .where(eq(tripsWithDeleted.id, trip.id));
    await sendFlySafeCorrections(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId,
      emailProvider: fakeEmail({ status: "failed", retryable: true }).provider,
    });
    const before = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(before).toHaveLength(1);
    await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
    });
    const after = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(after).toHaveLength(0);
  });

  it("does not carry an original recipient snapshot onto a different person's record", async () => {
    const { db, shop, second, bookingId, staff } = await namesakes();
    await recordFlySafeTold(db, {
      shopId: shop.id,
      bookingId,
      hours: 18,
      recipientEmail: "original@example.com",
    });
    const result = await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
    });
    expect(result).toMatchObject({ ok: true, flySafeFollowUp: true });
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(seat?.flySafeRecipientSealed).toBeNull();
    expect(seat?.flySafeRecipientUnknown).toBe(true);
  });

  it("moves the seat to the other namesake and keeps it held", async () => {
    const { db, shop, trip, first, second, bookingId, staff } = await namesakes();
    const result = await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
    });
    expect(result).toEqual({ ok: true, tripId: trip.id, seatIds: [bookingId] });

    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(seat?.personId).toBe(second);
    expect(seat?.offlineAssignmentGeneration).not.toBe(0);
    // Never a confirmation: the hold, its name and its reason all stand.
    expect(seat?.identityUnconfirmedAt).not.toBeNull();
    expect(seat?.identityBookedAs).toBe("Alex Kim");
    const readiness = await getBookingReadiness(db, shop.id, bookingId);
    expect(readiness?.blockers.map((b) => b.code)).toContain("identity_unconfirmed");

    expect((await listTripActivity(db, shop.id, trip.id)).map((e) => e.code)).toContain(
      "identity_repointed",
    );
    const left = await pagedDiverActivity(db, shop.id, first, { page: 1 });
    expect(left.rows.map((e) => e.code)).toContain("identity_repointed_off");
    const onto = await pagedDiverActivity(db, shop.id, second, { page: 1 });
    expect(onto.rows.map((e) => e.code)).toContain("identity_repointed_onto");
  });

  it("moves a found item recorded on the held seat onto the other diver", async () => {
    const { db, shop, trip, first, second, bookingId, staff } = await namesakes();
    const recorded = await recordLostItem(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId,
      description: "Blue mask in a red case",
      actorPersonId: staff.id,
    });
    if (!recorded.ok) throw new Error(`lost item refused: ${recorded.reason}`);
    expect(recorded.item.personId).toBe(first);

    await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
    });
    const [item] = await db.select().from(lostItems).where(eq(lostItems.id, recorded.item.id));
    expect(item?.personId).toBe(second);
    expect(item?.bookingId).toBe(bookingId);
  });

  it("lets the desk tell the new diver about an item the old guess was already told of", async () => {
    const { db, shop, trip, first, second, bookingId, staff } = await namesakes();
    const recorded = await recordLostItem(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId,
      description: "Blue mask in a red case",
      actorPersonId: staff.id,
    });
    if (!recorded.ok) throw new Error(`lost item refused: ${recorded.reason}`);
    const email = fakeEmail();
    const [firstRow] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, first));
    const [secondRow] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, second));
    expect(
      await tellLostItemOwner(
        db,
        { shopId: shop.id, itemId: recorded.item.id },
        { emailProvider: email.provider },
      ),
    ).toEqual({ ok: true, channel: "email" });

    await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
    });
    const [moved] = await db.select().from(lostItems).where(eq(lostItems.id, recorded.item.id));
    expect(moved).toMatchObject({ personId: second, toldAt: null, toldChannel: null });

    expect(
      await tellLostItemOwner(
        db,
        { shopId: shop.id, itemId: recorded.item.id },
        { emailProvider: email.provider },
      ),
    ).toEqual({ ok: true, channel: "email" });
    expect(email.sent.map((sent) => sent.to)).toEqual([firstRow?.email, secondRow?.email]);
  });

  it("supersedes the old match's release on the seat", async () => {
    const { db, shop, first, second, bookingId, staff } = await namesakes();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null })
      .where(eq(bookings.id, bookingId));
    await issueWaiverRequest(db, { shopId: shop.id, bookingId });
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, bookingId));

    const result = await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
    });
    expect(result.ok).toBe(true);
    const live = await db
      .select()
      .from(waiverRecords)
      .where(and(eq(waiverRecords.bookingId, bookingId), isNull(waiverRecords.supersededAt)));
    expect(live).toEqual([]);
    const filed = await db
      .select({ personId: waiverRecords.personId, moved: waiverRecords.movedFromPersonId })
      .from(waiverRecords)
      .where(eq(waiverRecords.bookingId, bookingId));
    expect(filed.every((row) => row.personId === second && row.moved === first)).toBe(true);
  });

  // Security review M1: what the old match half-typed on the link stays with
  // nobody, including the shop questions' draft.
  it("clears every draft on the link it moves", async () => {
    const { db, shop, second, bookingId, staff } = await namesakes();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null })
      .where(eq(bookings.id, bookingId));
    await issueWaiverRequest(db, { shopId: shop.id, bookingId });
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, bookingId));
    expect((await halfTypedDrafts(db, bookingId)).length).toBeGreaterThan(0);

    const result = await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
    });
    expect(result.ok).toBe(true);
    const moved = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.bookingId, bookingId));
    expect(moved.length).toBeGreaterThan(0);
    for (const row of moved) {
      expect(row.personId).toBe(second);
      expect(await draftsOf(db, row.id)).toEqual([]);
    }
  });

  it("refuses another shop's namesake", async () => {
    const { db, shop, bookingId, staff } = await namesakes();
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-repoint", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!other) throw new Error("shop insert failed");
    const elsewhere = await person(db, other.id, "Alex Kim");

    expect(
      await repointHeldBooking(db, {
        shopId: shop.id,
        bookingId,
        actorPersonId: staff.id,
        toPersonId: elsewhere,
      }),
    ).toEqual({ ok: false, reason: "person_unavailable" });
    // And the seat cannot be reached from the other shop either.
    expect(
      await repointHeldBooking(db, {
        shopId: other.id,
        bookingId,
        actorPersonId: staff.id,
        toPersonId: elsewhere,
      }),
    ).toEqual({ ok: false, reason: "not_held" });
  });

  it("refuses a removed namesake, someone of another name, and the same record", async () => {
    const { db, shop, first, bookingId, staff } = await namesakes();
    const removed = await person(db, shop.id, "Alex Kim");
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, removed));
    const stranger = await person(db, shop.id, "Alexa Kim");
    for (const toPersonId of [removed, stranger, first]) {
      expect(
        await repointHeldBooking(db, {
          shopId: shop.id,
          bookingId,
          actorPersonId: staff.id,
          toPersonId,
        }),
      ).toEqual({ ok: false, reason: "person_unavailable" });
    }
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(seat?.personId).toBe(first);
  });

  it("refuses a seat that is not held, or held for another reason", async () => {
    const { db, shop, second, bookingId, staff } = await namesakes();
    const input = { shopId: shop.id, bookingId, actorPersonId: staff.id, toPersonId: second };
    await db
      .update(bookings)
      .set({ identityBookedAs: "Sam Kim" })
      .where(eq(bookings.id, bookingId));
    expect(await repointHeldBooking(db, input)).toEqual({
      ok: false,
      reason: "person_unavailable",
    });
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null, identityBookedAs: null })
      .where(eq(bookings.id, bookingId));
    expect(await repointHeldBooking(db, input)).toEqual({ ok: false, reason: "not_held" });
  });

  it("refuses a seat on a medical hold, and moves nothing", async () => {
    const { db, shop, first, second, bookingId, staff } = await namesakes();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null })
      .where(eq(bookings.id, bookingId));
    await issueWaiverRequest(db, { shopId: shop.id, bookingId });
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, bookingId));
    await db
      .update(waiverRecords)
      .set({ status: "medical_review", medicalReviewRequired: true, ...diverSignatureFields() })
      .where(eq(waiverRecords.bookingId, bookingId));

    expect(
      await repointHeldBooking(db, {
        shopId: shop.id,
        bookingId,
        actorPersonId: staff.id,
        toPersonId: second,
      }),
    ).toEqual({ ok: false, reason: "medical_hold" });
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(seat?.personId).toBe(first);
  });

  it("refuses a namesake already on that departure", async () => {
    const { db, shop, trip, second, bookingId, staff } = await namesakes();
    const [owner] = await db
      .select({ email: peopleWithRemoved.email })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, second));
    const theirs = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "alex kim",
      email: owner?.email ?? "",
    });
    if (!theirs.ok || theirs.personId !== second) throw new Error("setup failed");
    expect(
      await repointHeldBooking(db, {
        shopId: shop.id,
        bookingId,
        actorPersonId: staff.id,
        toPersonId: second,
      }),
    ).toEqual({ ok: false, reason: "already_on_departure" });
  });

  // Security review Y4: a departure that has finished or been cancelled moves
  // nobody, by re-point or by split.
  it.each([
    [
      "returned",
      { startsAt: new Date("2020-01-01T09:00:00Z"), endsAt: new Date("2020-01-01T12:00:00Z") },
    ],
    ["cancelled", calledOffColumns()],
  ])("refuses a seat on a %s departure, by re-point and by split", async (_label, patch) => {
    const { db, shop, trip, first, second, bookingId, staff } = await namesakes();
    await db.update(tripsWithDeleted).set(patch).where(eq(tripsWithDeleted.id, trip.id));
    expect(
      await repointHeldBooking(db, {
        shopId: shop.id,
        bookingId,
        actorPersonId: staff.id,
        toPersonId: second,
      }),
    ).toEqual({ ok: false, reason: "departure_closed" });
    expect(
      await splitBookingIdentity(db, {
        shopId: shop.id,
        bookingId,
        actorPersonId: staff.id,
        fullName: "Alex Kim",
        adultAttested: true,
      }),
    ).toEqual({ ok: false, reason: "departure_closed" });
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(seat?.personId).toBe(first);
  });

  // Agency review G8: a seat of theirs the pre-check cannot see still lands
  // as the refusal, never as a thrown unique violation.
  it("answers a seat the pre-check missed as already on the departure", async () => {
    const { db, shop, second, bookingId, staff } = await namesakes();
    const [other] = await db
      .insert(shops)
      .values({ name: "Race Shop", slug: "race-shop-repoint", timezone: "UTC" })
      .returning({ id: shops.id });
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    if (!other || !seat) throw new Error("setup failed");
    const { id: _id, ...copy } = seat;
    await db.execute(sql`set local session_replication_role = replica`);
    await db.insert(bookings).values({
      ...copy,
      shopId: other.id,
      personId: second,
      identityUnconfirmedAt: null,
      identityBookedAs: null,
    });
    await db.execute(sql`set local session_replication_role = origin`);
    expect(
      await repointHeldBooking(db, {
        shopId: shop.id,
        bookingId,
        actorPersonId: staff.id,
        toPersonId: second,
      }),
    ).toEqual({ ok: false, reason: "already_on_departure" });
  });

  it("moves the booker's other same-name held seats along when named", async () => {
    const { db, shop, other, first, second, bookingId, staff } = await namesakes();
    const [owner] = await db
      .select({ email: peopleWithRemoved.email })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, first));
    const again = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: other.id,
      fullName: "Alex Kim",
      email: owner?.email ?? "",
    });
    if (!again.ok) throw new Error("setup failed");
    await db
      .update(bookings)
      .set({
        identityUnconfirmedAt: nowDate(),
        identityBookedAs: "alex kim",
      })
      .where(eq(bookings.id, again.bookingId));

    const result = await repointHeldBooking(db, {
      shopId: shop.id,
      bookingId,
      actorPersonId: staff.id,
      toPersonId: second,
      sameNameSeatIds: [again.bookingId],
    });
    expect(result).toMatchObject({ ok: true, seatIds: [bookingId, again.bookingId] });
    const moved = await db
      .select({ personId: bookings.personId, held: bookings.identityUnconfirmedAt })
      .from(bookings)
      .where(eq(bookings.personId, second));
    expect(moved).toHaveLength(2);
    expect(moved.every((row) => row.held !== null)).toBe(true);
  });
});
