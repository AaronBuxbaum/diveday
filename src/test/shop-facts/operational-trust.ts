import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { formBuddyTeam } from "@/db/boarding/buddy-teams";
import { recordCrewRollCall, recordRollCall } from "@/db/boarding/manifests";
import { markKindIs } from "@/db/boarding/roll-call-subject";
import type { AppDb } from "@/db/client";
import { captureDepartureBoatSafety } from "@/db/safety/boat-safety";
import {
  boats,
  bookings,
  cards,
  courses,
  peopleWithRemoved,
  personRoles,
  rollCallEventsBothSubjects,
  tripAssignments,
  tripRequirements,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { listStaff } from "@/db/trips/trips";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { HOUR_MS } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";

const OPERATIONAL_STATES = ["capacity", "boat", "historic", "buddy", "intro", "ashore"] as const;
export type OperationalState = (typeof OPERATIONAL_STATES)[number];

/**
 * **A bounded departure a capture can trust the numbers of** (`operationalTrust`):
 * two hulls, four seats of every passenger kind, signed waivers and verified
 * cards, then the one state `state` names: a boat counted to its certified
 * limit (`capacity`), crew counted with passengers still ashore (`boat`), a
 * departure whose papers were captured on the hull it later left (`historic`),
 * a blocked junior (`buddy`), a buddy team on an intro session (`intro`) or one
 * whose junior stayed ashore (`ashore`).
 *
 * `certificationInterval` (capacity only) restamps the first passenger's
 * boarding as a true same-minute ordering: a tap, then a certification read
 * that starts and ends later, for the paper record that prints both.
 */
export const operationalTrustArgs = z
  .object({
    state: z.enum(OPERATIONAL_STATES),
    certificationInterval: z.boolean().optional(),
  })
  .strict()
  .refine(({ state, certificationInterval }) => !certificationInterval || state === "capacity");

export async function seedOperationalTrustFact(
  db: AppDb,
  shop: { id: string; timezone: string },
  { state, certificationInterval }: z.output<typeof operationalTrustArgs>,
  now: Date,
) {
  const operationalTrust = await seedOperationalTrust(db, shop, state, now);
  if (certificationInterval) {
    // A true same-minute ordering: a tap, then a read that starts and ends later.
    const seat = operationalTrust.seats[0];
    if (!seat) throw new Error("certification fixture seat missing");
    await db
      .update(rollCallEventsBothSubjects)
      .set({
        occurredAt: new Date(now.getTime() + 1),
        certificationSnapshotStartedAt: new Date(now.getTime() + 45_125),
        certificationSnapshotCapturedAt: new Date(now.getTime() + 45_175),
      })
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, shop.id),
          markKindIs(rollCallEventsBothSubjects, "seat"),
          eq(rollCallEventsBothSubjects.bookingId, seat.bookingId),
          eq(rollCallEventsBothSubjects.checkpoint, "departure"),
        ),
      );
  }
  return operationalTrust;
}

/** Synthetic, bounded departures, only ever written into a demo shop by the test door. */
export async function seedOperationalTrust(
  db: AppDb,
  shop: { id: string; timezone: string },
  state: OperationalState,
  now: Date,
) {
  const staff = (await listStaff(db, shop.id)).slice(0, 2).map((entry) => entry.person);
  const [actor, lastCrew] = staff;
  if (!actor || !lastCrew) throw new Error("operational fixture needs two seeded crew");
  const [hull, replacement] = await db
    .insert(boats)
    .values([
      {
        shopId: shop.id,
        name: "Trust I",
        capacity: 4,
        certifiedTotalPersons: 5,
        callSign: "TRUST1",
      },
      {
        shopId: shop.id,
        name: "Trust II",
        capacity: 4,
        certifiedTotalPersons: 7,
        callSign: "TRUST2",
      },
    ])
    .returning();
  if (!hull || !replacement) throw new Error("operational fixture boats missing");
  const [intro] =
    state === "intro"
      ? await db
          .select({ id: courses.id })
          .from(courses)
          .where(and(eq(courses.shopId, shop.id), eq(courses.isIntroCourse, true)))
          .limit(1)
      : [];
  if (state === "intro" && !intro) throw new Error("operational fixture intro course missing");
  const startsAt = new Date(now.getTime() + (state === "historic" ? -2 : 1) * HOUR_MS);
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Operational trust departure",
      boatId: hull.id,
      courseId: intro?.id ?? null,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
      capacity: 4,
      plannedDives: 2,
    })
    .returning();
  if (!trip) throw new Error("operational fixture departure missing");
  await db.insert(tripRequirements).values({
    shopId: shop.id,
    tripId: trip.id,
    requiresWaiver: true,
    minimumCertificationLevel: intro ? null : "open_water",
  });
  await db.insert(tripAssignments).values(
    staff.map((person, index) => ({
      shopId: shop.id,
      tripId: trip.id,
      personId: person.id,
      tripRole: index === 0 ? ("captain" as const) : ("divemaster" as const),
    })),
  );

  const names = ["Ari Vale", "Bea Quill", "Cora North", "Dax Reed"];
  const seats = [];
  for (const [index, fullName] of names.entries()) {
    const participantType =
      index === 2 ? ("snorkeler" as const) : index === 3 ? ("rider" as const) : ("diver" as const);
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({
        shopId: shop.id,
        fullName,
        email: `operational-${index}-${trip.id}@example.com`,
        dateOfBirth: "1990-01-01",
      })
      .returning();
    if (!person) throw new Error("operational fixture person missing");
    await db.insert(personRoles).values({ personId: person.id, role: "diver" });
    const [booking] = await db
      .insert(bookings)
      .values({
        shopId: shop.id,
        tripId: trip.id,
        personId: person.id,
        bookedAs: participantType,
        participantType,
      })
      .returning();
    if (!booking) throw new Error("operational fixture seat missing");
    if (participantType === "diver") {
      await db.insert(cards).values({
        kind: "level",
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        level: "open_water",
        identifier: `OPERATIONAL-${state}-${index}`,
        status: "verified",
        reviewedByPersonId: actor.id,
        reviewedAt: now,
      });
    }
    const waiver = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id });
    if (!waiver.ok) throw new Error(`operational waiver refused: ${waiver.reason}`);
    const signed = await completeWaiver(db, waiver.key, {
      signerName: fullName,
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    if (!signed.ok) throw new Error("operational waiver signature refused");
    seats.push({ bookingId: booking.id, personId: person.id, fullName, participantType });
  }
  const [junior, adult] = seats;
  if (!junior || !adult) throw new Error("operational fixture pair missing");

  if (state === "capacity") {
    for (const seat of seats) {
      const result = await recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId: seat.bookingId,
        recordedByPersonId: actor.id,
        status: "boarded",
        occurredAt: now,
      });
      if (!result.ok) throw new Error(`operational passenger boarding refused: ${result.reason}`);
    }
  }
  if (state === "capacity" || state === "boat") {
    const result = await recordCrewRollCall(db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: actor.id,
      recordedByPersonId: actor.id,
      status: "boarded",
      occurredAt: now,
    });
    if (!result.ok) throw new Error(`operational crew count refused: ${result.reason}`);
  }
  if (state === "historic") {
    await captureDepartureBoatSafety(db, shop.id, trip.id, new Date(startsAt.getTime() - HOUR_MS));
    // A preserved historical mismatch, not an edit the current app would permit.
    await db
      .update(tripsWithDeleted)
      .set({ boatId: replacement.id })
      .where(and(eq(tripsWithDeleted.id, trip.id), eq(tripsWithDeleted.shopId, shop.id)));
  }
  if (state === "buddy" || state === "ashore") {
    const localDay = calendarDateInTimezone(startsAt, shop.timezone);
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: `${Number(localDay.slice(0, 4)) - 11}${localDay.slice(4)}` })
      .where(and(eq(peopleWithRemoved.id, junior.personId), eq(peopleWithRemoved.shopId, shop.id)));
    // Signed first, then withdrawn: the panel must retain the shared blocked verdict.
    await db
      .update(waiverRecords)
      .set({ supersededAt: now })
      .where(
        and(
          eq(waiverRecords.shopId, shop.id),
          eq(waiverRecords.personId, junior.personId),
          isNull(waiverRecords.supersededAt),
        ),
      );
  }
  if (state === "ashore" || state === "intro") {
    const team = await formBuddyTeam(db, {
      shopId: shop.id,
      tripId: trip.id,
      recordedByPersonId: actor.id,
      now,
      members: [junior, adult].map((seat) => ({
        kind: "diver" as const,
        bookingId: seat.bookingId,
      })),
    });
    if (!team.ok) throw new Error(`operational buddy team refused: ${team.reason}`);
  }
  if (state === "ashore") {
    for (const [seat, status] of [
      [junior, "not_boarded"],
      [adult, "boarded"],
    ] as const) {
      const result = await recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId: seat.bookingId,
        recordedByPersonId: actor.id,
        status,
        occurredAt: now,
      });
      if (!result.ok) throw new Error(`operational ashore mark refused: ${result.reason}`);
    }
  }
  return {
    tripId: trip.id,
    boatId: hull.id,
    boatName: hull.name,
    replacementBoatId: replacement.id,
    replacementBoatName: replacement.name,
    limit: 5,
    aboard: state === "capacity" ? 5 : 0,
    crewName: lastCrew.fullName,
    crewId: lastCrew.id,
    seats,
  };
}
