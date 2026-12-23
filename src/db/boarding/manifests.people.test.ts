import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  bookings,
  peopleWithRemoved,
  personRoles,
  rollCallEventsBothSubjects,
  tripAssignments,
  userAccounts,
} from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { serializeManifests } from "@/lib/boarding/offline-manifests";
import { ageOnDate, birthdayCallout } from "@/lib/people/age";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate, nowMs } from "@/lib/time/clock";
import { ctx, manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { getTripManifest, recordRollCall } from "./manifests";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

/**
 * Security review of the live-roles work (commits 78ba3c4 / 98e3bd9). The
 * writer authorized its recorder with its own `person_roles` join and checked
 * neither `people.deleted_at` nor `user_accounts.status`, so a person the shop
 * had already removed still wrote real `roll_call_events` rows — head-count
 * entries in the record of who came back from a dive, attributed to somebody
 * who is not there.
 *
 * `/api/offline-manifests/sync` refuses both cases at the door, so this was
 * never exploitable through the shipped path. It is the defence-in-depth layer:
 * `recordRollCall` is a `src/db` writer, and the next call site — a route, a
 * cron, an import — would have inherited the hole. The refusal a caller sees is
 * the writer's existing `staff_not_found`, because it is the same answer to the
 * same question: whoever is claiming to record this is not this shop's staff.
 */
describe("the roll-call recorder must be live staff (defense in depth)", () => {
  /** Rows written against this booking, whatever the checkpoint or status. */
  async function eventsFor(
    db: Awaited<ReturnType<typeof manifestContext>>["db"],
    tripId: string,
    bookingId: string,
  ) {
    return db
      .select()
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, tripId),
          eq(rollCallEventsBothSubjects.bookingId, bookingId),
        ),
      );
  }

  it("refuses a deleted person, and writes no roll-call row for them", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    // Removed from the roster. `removeStaffMember` soft-deletes the person and
    // does not touch `person_roles`, so the role row they were authorized by is
    // still sitting there.
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, staff.id));

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });

    // The outcome that matters: a refusal that still wrote the row would be no
    // fix at all, because the row is the thing an incident report is read off.
    expect(await eventsFor(db, reef.id, booking.booking.id)).toEqual([]);
  });

  it("refuses a disabled account still holding a stale role row, and writes no roll-call row", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    // Access revoked, roster row intact — the ordinary "they left, keep the
    // history" shape. Sign-in already refuses this account; until now the
    // writer did not.
    await db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, staff.id));
    expect(
      await db.select().from(personRoles).where(eq(personRoles.personId, staff.id)),
    ).not.toEqual([]);

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });

    expect(await eventsFor(db, reef.id, booking.booking.id)).toEqual([]);
  });

  it("still lets a live staff member record, and still refuses one demoted to diver", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    // The control for both refusals above: same shop, same booking, same call
    // — only the recorder's standing differs.
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(await eventsFor(db, reef.id, booking.booking.id)).toMatchObject([
      { recordedByPersonId: staff.id, status: "not_boarded" },
    ]);

    // Demotion is the case the original hand-rolled join did catch, and the
    // rewrite must keep catching it: every staff role gone, a `diver` row left.
    await db
      .delete(personRoles)
      .where(and(eq(personRoles.personId, staff.id), inArray(personRoles.role, [...STAFF_ROLES])));
    await db.insert(personRoles).values({ personId: staff.id, role: "diver" });

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        checkpoint: "after_dive_1",
      }),
    ).resolves.toEqual({ ok: false, reason: "staff_not_found" });
    // Still just the one row the live staff member wrote.
    expect(await eventsFor(db, reef.id, booking.booking.id)).toHaveLength(1);
  });
});

describe("age on the crew's boarding list (H-20260730-minimum-age-gate-data)", () => {
  it("carries age, minor status, and a birthday for divers with a date on file", async () => {
    const { db, shop, reef } = await manifestContext();
    const manifest = await getTripManifest(db, shop.id, reef.id, "departure");
    if (!manifest) throw new Error("expected a manifest");

    // The seed gives a handful of divers a date of birth, including one
    // 13-year-old with a birthday two days out (src/db/seed/index.ts).
    const withAge = manifest.divers.filter((diver) => diver.age !== null);
    expect(withAge.length).toBeGreaterThan(0);

    const minors = manifest.divers.filter((diver) => diver.minor);
    expect(minors.length).toBeGreaterThan(0);
    for (const minor of minors) {
      expect(minor.age).not.toBeNull();
      expect(minor.age as number).toBeLessThan(18);
    }

    const celebrating = manifest.divers.filter((diver) => diver.birthday);
    expect(celebrating.length).toBeGreaterThan(0);
    expect(celebrating[0].birthday).toMatchObject({ status: "soon" });
  });

  it("stays silent for divers the shop has never asked — no 'unknown age' down the boat", async () => {
    const { db, shop, reef } = await manifestContext();
    const manifest = await getTripManifest(db, shop.id, reef.id, "departure");
    if (!manifest) throw new Error("expected a manifest");

    const withoutDate = manifest.divers.filter((diver) => diver.age === null);
    expect(withoutDate.length).toBeGreaterThan(0);
    for (const diver of withoutDate) {
      expect(diver.minor).toBe(false);
      expect(diver.birthday).toBeNull();
    }
  });

  it("calls a seat booked as Under 18 a minor when the shop holds no date of birth", async () => {
    // The roster's Minor badge reads the seat stamp; the
    // crew's list and boat papers must say the same thing, with no age.
    const { db, shop, reef } = await manifestContext();
    const before = await getTripManifest(db, shop.id, reef.id, "departure");
    const undated = before?.divers.find((diver) => diver.age === null);
    if (!undated) throw new Error("expected a diver with no date of birth");
    await db
      .update(bookings)
      .set({ minorDeclaredAt: new Date("2026-07-20T12:00:00Z") })
      .where(eq(bookings.id, undated.bookingId));

    const manifest = await getTripManifest(db, shop.id, reef.id, "departure");
    const row = manifest?.divers.find((diver) => diver.bookingId === undated.bookingId);
    expect(row?.minor).toBe(true);
    expect(row?.age).toBeNull();
  });

  it("lets a date of birth on file outrank the Under 18 stamp", async () => {
    const { db, shop, reef } = await manifestContext();
    const before = await getTripManifest(db, shop.id, reef.id, "departure");
    const adult = before?.divers.find((diver) => diver.age !== null && !diver.minor);
    if (!adult) throw new Error("expected an adult with a date of birth");
    await db
      .update(bookings)
      .set({ minorDeclaredAt: new Date("2026-07-20T12:00:00Z") })
      .where(eq(bookings.id, adult.bookingId));

    const manifest = await getTripManifest(db, shop.id, reef.id, "departure");
    const row = manifest?.divers.find((diver) => diver.bookingId === adult.bookingId);
    expect(row?.minor).toBe(false);
  });

  it("never lets age become a boarding gate", async () => {
    // A minor is a fact the crew is told, not a refusal. Nothing about being
    // under 18 may add a readiness blocker of its own.
    const { db, shop, reef } = await manifestContext();
    const manifest = await getTripManifest(db, shop.id, reef.id, "departure");
    if (!manifest) throw new Error("expected a manifest");
    for (const diver of manifest.divers.filter((entry) => entry.minor)) {
      expect(diver.readiness.blockers.map((blocker) => blocker.code)).not.toContain("minor");
    }
  });
});

describe("age and birthdays are measured on the day of the dive", () => {
  it("uses the trip date, not the day staff happen to open the page", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    // A trip far enough out that "today" and "the day of the dive" cannot both
    // fall inside the birthday window — that gap is what makes this discriminating.
    const far = trips
      .filter((trip) => trip.startsAt.getTime() - nowMs() > 20 * 24 * 60 * 60 * 1000)
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0];
    if (!far) throw new Error("seed should contain a trip more than 20 days out");
    const [booking] = await getTripRoster(db, shop.id, far.id);
    if (!booking) throw new Error("expected a booking on that trip");

    // Born so they turn 30 exactly on the day the boat sails.
    const sailing = calendarDateInTimezone(far.startsAt, shop.timezone);
    const dateOfBirth = `${Number(sailing.slice(0, 4)) - 30}${sailing.slice(4)}`;
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth })
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.id, booking.person.id)),
      );

    const manifest = await getTripManifest(db, shop.id, far.id, "departure");
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    if (!diver) throw new Error("diver missing from manifest");

    // Measured on the trip date: it is their birthday that day, and they are 30.
    expect(diver.birthday).toEqual({ status: "today" });
    expect(diver.age).toBe(30);
    // Measured from "now" it would be weeks away — outside the window entirely,
    // and they would still be 29. Both would be wrong on the boat.
    expect(
      birthdayCallout(dateOfBirth, calendarDateInTimezone(nowDate(), shop.timezone)),
    ).toBeNull();
    expect(ageOnDate(dateOfBirth, calendarDateInTimezone(nowDate(), shop.timezone))).toBe(29);
  });
});

/**
 * DOM-H1. Crew hold no booking, so `roll_call_events` — whose only subject
 * column is a `notNull` `bookingId` — has no id it could even record them
 * against. The interim slice is a per-checkpoint attested count that keeps the
 * checkpoint from reading complete. See ADR
 * 20260804-crew-roll-call-is-per-person.
 */
describe("crew emergency contacts (in-memory PGlite)", () => {
  it("carries each crew member's emergency contact off their person record", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .update(peopleWithRemoved)
      .set({
        emergencyContactName: "Marta Okonkwo (sister)",
        emergencyContactPhone: "+1-305-555-0114",
      })
      .where(eq(peopleWithRemoved.id, staff.id));
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id, tripRole: "captain" })
      .onConflictDoNothing();

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const member = manifest?.crew.find((crew) => crew.id === staff.id);
    expect(member).toMatchObject({
      emergencyContactName: "Marta Okonkwo (sister)",
      emergencyContactPhone: "+1-305-555-0114",
    });
  });

  /**
   * **The day's job narrows; it does not erase the rating**. An
   * Assistant Instructor rostered as the day's divemaster read "Divemaster" on
   * the manifest, the departure log and the incident export, the documents an
   * insurer reads. `roles` stays the job; the rating rides beside it.
   */
  it("keeps a professional's standing rating beside the job the roster recorded", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .delete(personRoles)
      .where(and(eq(personRoles.personId, staff.id), inArray(personRoles.role, [...STAFF_ROLES])));
    await db.insert(personRoles).values([
      { personId: staff.id, role: "divemaster" },
      { personId: staff.id, role: "assistant_instructor" },
    ]);
    await db.delete(tripAssignments).where(eq(tripAssignments.tripId, reef.id));
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id, tripRole: "divemaster" });

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const member = manifest?.crew.find((crew) => crew.id === staff.id);
    // The narrowed job is what the boat reads, unchanged.
    expect(member?.roles).toEqual(["divemaster"]);
    // The rating the job does not already say, and only that one.
    expect(member?.standingRatings).toEqual(["assistant_instructor"]);
  });

  it("carries no rating for a job left unset, which already prints the standing roles", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .delete(personRoles)
      .where(and(eq(personRoles.personId, staff.id), inArray(personRoles.role, [...STAFF_ROLES])));
    await db.insert(personRoles).values([
      { personId: staff.id, role: "divemaster" },
      { personId: staff.id, role: "assistant_instructor" },
    ]);
    await db.delete(tripAssignments).where(eq(tripAssignments.tripId, reef.id));
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id });

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const member = manifest?.crew.find((crew) => crew.id === staff.id);
    expect(member?.roles).toEqual(expect.arrayContaining(["divemaster", "assistant_instructor"]));
    expect(member?.standingRatings).toEqual([]);
  });

  it("reads null for a crew member nobody has been asked about", async () => {
    // The ordinary state, and it must stay expressible: nobody is asked for a
    // crew contact at hire, and the row says "Not on file" in words rather
    // than printing a blank the reader has to interpret.
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .update(peopleWithRemoved)
      .set({ emergencyContactName: null, emergencyContactPhone: null })
      .where(eq(peopleWithRemoved.id, staff.id));
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id, tripRole: "captain" })
      .onConflictDoNothing();

    const manifest = await getTripManifest(db, shop.id, reef.id);
    const member = manifest?.crew.find((crew) => crew.id === staff.id);
    expect(member).toMatchObject({
      emergencyContactName: null,
      emergencyContactPhone: null,
    });
  });

  it("keeps crew contacts out of the offline snapshot", async () => {
    // The dock copy is an explicit allow-list, and it stays that way: a crew
    // contact is personal data about a colleague retained on personal phones
    // for up to 14 days, and whether it belongs there is its own decision
    // (H-20260730-minimum-age-gate-data's lesson — `age`, `minor` and `birthday` reached that payload by
    // riding along on a type). The live manifest gained two fields here; the
    // snapshot deliberately gained none.
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .update(peopleWithRemoved)
      .set({ emergencyContactName: "Marta Okonkwo", emergencyContactPhone: "+1-305-555-0114" })
      .where(eq(peopleWithRemoved.id, staff.id));
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id, tripRole: "captain" })
      .onConflictDoNothing();

    const manifest = await getTripManifest(db, shop.id, reef.id);
    if (!manifest) throw new Error("manifest missing");
    const payload = serializeManifests({
      manifests: [manifest],
      shop: {
        slug: shop.slug,
        name: shop.name,
        timezone: shop.timezone,
        emergencyReference: shop.emergencyReference,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });
    const crew = JSON.stringify(payload.manifests[0]?.crew);
    expect(crew).toContain(staff.fullName);
    expect(crew).not.toContain("Marta Okonkwo");
    expect(crew).not.toContain("555-0114");
  });
});
