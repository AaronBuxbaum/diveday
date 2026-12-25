import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formBuddyTeam } from "@/db/boarding/buddy-teams";
import { bookings, peopleWithRemoved, tripDives, tripsWithDeleted } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  insertBooking,
  insertCard,
  insertDiveSite,
  insertPerson,
  insertStaff,
  insertTrip,
  insertTripAssignment,
} from "@/test/rows";
import { charterContext, markSeat } from "@/test/training-mark-context";
import { getTripManifest, logOfflineRetractionSignals } from "./build";

const ctx = fileScopedShopContext();

async function seated() {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const person = await insertPerson(db, shop.id);
  const seat = await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: person.id });
  const set = (values: Partial<typeof bookings.$inferInsert>) =>
    db.update(bookings).set(values).where(eq(bookings.id, seat.id));
  const row = async () => {
    const [diver] = (await getTripManifest(db, shop.id, trip.id))?.divers ?? [];
    if (!diver) throw new Error("the diver is not on the manifest");
    return diver;
  };
  return { db, shop, trip, person, seat, set, row };
}

it("has no manifest for a trip this shop does not have", async () => {
  const { db, shop, trip } = await seated();
  const nobody = "00000000-0000-4000-8000-000000000001";
  expect(await getTripManifest(db, shop.id, nobody)).toBeNull();
  expect(await getTripManifest(db, nobody, trip.id)).toBeNull();
});

it("puts nitrox beside a diver only when they asked for it and hold the card", async () => {
  const { db, shop, person, set, row } = await seated();
  await set({ wantsNitrox: true });
  expect((await row()).nitroxRequested).toBe(false);
  await insertCard(db, {
    shopId: shop.id,
    personId: person.id,
    kind: "nitrox",
    status: "verified",
    reviewedAt: nowDate(),
    reviewedByPersonId: person.id,
  });
  expect((await row()).nitroxRequested).toBe(true);
  await set({ wantsNitrox: false });
  expect((await row()).nitroxRequested).toBe(false);
});

it("shows who to call for a diver not yet confirmed, when the desk took a contact", async () => {
  const { set, row } = await seated();
  expect((await row()).identityClaim).toBeUndefined();
  await set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Sam Desk" });
  expect((await row()).identityClaim).toEqual({ bookedAs: "Sam Desk", heldEmergencyContact: null });
  await set({ heldEmergencyContactName: "Kim Desk", heldEmergencyContactPhone: "+13055550111" });
  expect((await row()).identityClaim).toEqual({
    bookedAs: "Sam Desk",
    heldEmergencyContact: { name: "Kim Desk", phone: "+13055550111" },
  });
});

it("says a training dive's site is unknown until the trip has one dive at one site", async () => {
  const marked = await charterContext(ctx);
  const { db, shop, charter, seat } = marked;
  await markSeat(marked);
  const trainingDive = async () =>
    (await getTripManifest(db, shop.id, charter.id))?.divers.find(
      (diver) => diver.bookingId === seat.id,
    )?.trainingDive;
  expect(await trainingDive()).toMatchObject({ siteAttributionUnknown: true });
  const site = await insertDiveSite(db, { shopId: shop.id });
  await db.delete(tripDives).where(eq(tripDives.tripId, charter.id));
  await db.insert(tripDives).values({ tripId: charter.id, diveNumber: 1, diveSiteId: site.id });
  await db
    .update(tripsWithDeleted)
    .set({ plannedDives: 1 })
    .where(eq(tripsWithDeleted.id, charter.id));
  const known = await trainingDive();
  expect(known).toMatchObject({ courseTitle: expect.any(String) });
  expect(known).not.toHaveProperty("siteAttributionUnknown");
});

it("shows a diver's photo and links their record only once it is known to be them", async () => {
  const { db, person, set, row } = await seated();
  const setPerson = (values: Partial<typeof peopleWithRemoved.$inferInsert>) =>
    db.update(peopleWithRemoved).set(values).where(eq(peopleWithRemoved.id, person.id));
  await setPerson({ staffPhotoPath: "/photos/sam.jpg" });
  expect(await row()).toMatchObject({ personId: person.id, photoPath: "/photos/sam.jpg" });
  await set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Sam Desk" });
  const unconfirmed = await row();
  expect(unconfirmed.photoPath).toBeNull();
  expect(unconfirmed).not.toHaveProperty("personId");
  await set({ identityUnconfirmedAt: null, identityBookedAs: null });
  await setPerson({ anonymizedAt: nowDate(), deletedAt: nowDate() });
  const erased = await row();
  expect(erased.photoPath).toBeNull();
  expect(erased).not.toHaveProperty("personId");
});

it("says why the desk turned a diver away, and nothing about one who sailed", async () => {
  const { set, row } = await seated();
  expect((await row()).turnedAwayReason).toBeNull();
  await set({ status: "no_show", turnedAwayAt: nowDate(), turnedAwayReason: "medical" });
  expect(await row()).toMatchObject({ turnedAway: true, turnedAwayReason: "medical" });
});

it("says whether the departure was cancelled", async () => {
  const { db, shop, trip } = await seated();
  const cancelled = async () => (await getTripManifest(db, shop.id, trip.id))?.trip.cancelled;
  expect(await cancelled()).toBe(false);
  await db
    .update(tripsWithDeleted)
    .set({ status: "cancelled", cancelledAt: nowDate() })
    .where(eq(tripsWithDeleted.id, trip.id));
  expect(await cancelled()).toBe(true);
});

it("starts a diver nobody has counted with nothing seen and nothing in dispute", async () => {
  const { row } = await seated();
  const { rollCall, rollCallContext } = await row();
  expect(rollCall).toBeUndefined();
  expect(rollCallContext).toEqual({
    meetingDay: 0,
    observedEvidenceIds: [],
    conflict: false,
    orderingUnknown: false,
    unknownMeetingDay: false,
    evidence: [],
  });
});

it("takes a standing count off the row while an old copy's count wants a recount", async () => {
  const { db, shop, trip, person, seat, row } = await seated();
  const count = {
    shopId: shop.id,
    tripId: trip.id,
    bookingId: seat.id,
    recordedByPersonId: person.id,
    status: "boarded" as const,
    occurredAt: nowDate(),
  };
  await seedRollCallEvidence(db, count);
  expect((await row()).rollCall).toMatchObject({ state: "boarded" });
  await seedRollCallEvidence(db, { ...count, source: "offline", offlineMeetingGeneration: 41 });
  expect((await row()).rollCall).not.toMatchObject({ state: "boarded" });
});

describe("the crew's rows", () => {
  async function twoCrew() {
    const { db, shop, trip, seat } = await seated();
    const mate = async (fullName: string) => {
      const person = await insertStaff(db, shop.id, ["divemaster"], { fullName });
      await insertTripAssignment(db, { shopId: shop.id, tripId: trip.id, personId: person.id });
      return person;
    };
    const [ana, bo] = [await mate("Ana Mate"), await mate("Bo Mate")];
    const crewRow = async (id: string) =>
      (await getTripManifest(db, shop.id, trip.id))?.crew.find((member) => member.id === id);
    return { db, shop, trip, seat, ana, bo, crewRow };
  }

  it("name everybody else on their buddy team, crew and divers both", async () => {
    const { db, shop, trip, seat, ana, bo, crewRow } = await twoCrew();
    expect(
      await formBuddyTeam(db, {
        shopId: shop.id,
        tripId: trip.id,
        members: [
          { kind: "diver", bookingId: seat.id },
          { kind: "crew", personId: ana.id },
          { kind: "crew", personId: bo.id },
        ],
        recordedByPersonId: ana.id,
        adultsConfirmed: true,
      }),
    ).toMatchObject({ ok: true });
    const others = (await crewRow(ana.id))?.buddyTeams?.[0]?.others ?? [];
    expect(others).toHaveLength(2);
    expect(others).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "diver", bookingId: seat.id }),
        { kind: "crew", personId: bo.id, fullName: "Bo Mate" },
      ]),
    );
  });

  it("name every other boat they are down for at the same time", async () => {
    const { db, shop, trip, ana, bo, crewRow } = await twoCrew();
    for (const title of ["North boat", "South boat"]) {
      const other = await insertTrip(db, shop.id, { title, startsAt: trip.startsAt });
      await insertTripAssignment(db, { shopId: shop.id, tripId: other.id, personId: ana.id });
    }
    expect((await crewRow(ana.id))?.clashes?.map((clash) => clash.title).toSorted()).toEqual([
      "North boat",
      "South boat",
    ]);
    expect((await crewRow(bo.id))?.clashes).toEqual([]);
  });
});

describe("what an offline undo leaves in the log", () => {
  afterEach(() => vi.restoreAllMocks());
  const undo = { shopId: "shop", tripId: "trip", status: "cleared", source: "offline" };
  const done = { ok: true };

  it.each([
    ["one that names no mark", undo, done, ["manifest.offline_retraction_unnamed"]],
    ["one that names its mark", { ...undo, retractsClientEventId: "tap" }, done, []],
    [
      "one that came too late",
      { ...undo, retractsClientEventId: "tap" },
      { ok: false, reason: "retraction_superseded" },
      ["manifest.offline_retraction_superseded"],
    ],
    ["a resend", undo, { ok: true, duplicate: true }, []],
    ["a live undo", { ...undo, source: "live" }, done, []],
    ["an ordinary mark", { ...undo, status: "boarded" }, done, []],
  ])("%s", (_name, input, outcome, events) => {
    const lines: string[] = [];
    for (const method of ["log", "warn"] as const)
      vi.spyOn(console, method).mockImplementation((line: unknown) => {
        lines.push(JSON.parse(String(line)).event);
      });
    logOfflineRetractionSignals(input, outcome);
    expect(lines).toEqual(events);
  });
});
