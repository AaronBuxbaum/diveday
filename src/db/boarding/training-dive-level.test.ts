import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { cancelBooking, createBooking } from "@/db/bookings/bookings";
import {
  bookings,
  cards,
  courses,
  diveSites,
  tripAssignments,
  tripDives,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import {
  markableTrainingDives,
  markableTrainingDivesFor,
  seatWithinRoom,
  trainingDiveReachOn,
  trainingDiveRoom,
  trustedCrewOfTrips,
} from "@/db/training/training-mark-resolve";
import { trainingMarksForRoster } from "@/db/training/training-marks";
import { createDiver } from "@/features/people/divers/store";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import {
  type CharterContext,
  charterContext as charterContextFor,
  markSeat,
  seatBlockerCodes,
} from "@/test/training-mark-context";
import { getBookingReadiness } from "./readiness";
import { crewSubject } from "./roll-call-subject";

/**
 * **A marked training dive takes the course's own minimum level when the
 * course's instructor is aboard**. The charter here asks Advanced; the student holds
 * a verified Open Water card and is enrolled on an Advanced course whose own
 * minimum is Open Water. Only a mark that stands counts, only as far down as
 * the course certifies, never for an intro session, and only with someone who
 * teaches the session rostered on the charter as its instructor by somebody
 * else and not counted off it at the dock.
 */
const fileCtx = fileScopedShopContext();

/**
 * The charter asks Open Water and the student holds no card; they are enrolled
 * on a PADI Open Water course (no minimum, certifies Open Water), so a marked
 * dive asks them no card at all. The course keeps its ratio.
 */
async function advancedCharter(): Promise<CharterContext> {
  const ctx = await charterContextFor(fileCtx);
  await ctx.db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: "open_water" })
    .where(eq(tripRequirements.tripId, ctx.charter.id));
  await ctx.db
    .update(courses)
    .set({
      minimumCertificationLevel: null,
      certifiesLevel: "open_water",
      isIntroCourse: false,
      agency: "padi",
      sourceTemplateSlug: null,
    })
    .where(eq(courses.id, ctx.course.courseId));
  await ctx.db
    .delete(cards)
    .where(and(eq(cards.kind, "level"), eq(cards.personId, ctx.course.personId)));
  return ctx;
}

/**
 * The charter asks Advanced; the student holds a verified Open Water card and
 * is enrolled on an Advanced course whose own minimum is Open Water. No ratio
 * is known for such a course, so its marked dives keep the charter's level.
 */
async function continuingEdCharter(): Promise<CharterContext> {
  const ctx = await advancedCharter();
  await ctx.db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: "advanced_open_water" })
    .where(eq(tripRequirements.tripId, ctx.charter.id));
  await ctx.db
    .update(courses)
    .set({ minimumCertificationLevel: "open_water", certifiesLevel: "advanced_open_water" })
    .where(eq(courses.id, ctx.course.courseId));
  await ctx.db.insert(cards).values({
    reviewedAt: nowDate(),
    reviewedByPersonId: ctx.course.personId,
    kind: "level",
    shopId: ctx.shop.id,
    personId: ctx.course.personId,
    agency: "padi",
    level: "open_water",
    identifier: "OW-2731",
    status: "verified",
  });
  return ctx;
}

type Role = "instructor" | "divemaster" | "captain";

async function roster(
  ctx: CharterContext,
  tripId: string,
  personId: string,
  tripRole: Role,
  assignedByPersonId: string = ctx.owner,
) {
  await ctx.db
    .delete(tripAssignments)
    .where(and(eq(tripAssignments.tripId, tripId), eq(tripAssignments.personId, personId)));
  await ctx.db
    .insert(tripAssignments)
    .values({ shopId: ctx.shop.id, tripId, personId, tripRole, assignedByPersonId });
}

/** The session's instructor, rostered as its instructor on both the session and the charter. */
async function teachesAndAboard(ctx: CharterContext, charterRole: Role = "instructor") {
  await roster(ctx, ctx.course.tripId, ctx.instructor, "instructor");
  await roster(ctx, ctx.charter.id, ctx.instructor, charterRole);
}

const levelCodes = async (ctx: CharterContext) =>
  (await seatBlockerCodes(ctx)).filter((code) => code.startsWith("certification_"));

async function rosterWarning(ctx: CharterContext) {
  const [seat] = await ctx.db.select().from(bookings).where(eq(bookings.id, ctx.seat.id));
  if (!seat) throw new Error("seat missing");
  const read = await trainingMarksForRoster(ctx.db, ctx.shop.id, ctx.charter, [
    {
      bookingId: seat.id,
      personId: seat.personId,
      participantType: seat.participantType,
      status: seat.status,
      identityHeld: seat.identityUnconfirmedAt !== null,
      trainingEnrollmentBookingId: seat.trainingEnrollmentBookingId,
      trainingMarkedAt: seat.trainingMarkedAt,
      trainingMarkedByPersonId: seat.trainingMarkedByPersonId,
      trainingClearedAt: seat.trainingClearedAt,
      trainingClearedByPersonId: seat.trainingClearedByPersonId,
      trainingClearedReason: seat.trainingClearedReason,
    },
  ]);
  return read.bySeat.get(ctx.seat.id)?.mark?.courseInstructorAboard;
}

describe("a marked training dive's level (issue #2731, in-memory PGlite)", () => {
  it("holds the unmarked seat to the charter's level, instructor aboard or not", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx);
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
  });

  it("keeps an explicit charter level even when the mark stands and the instructor is aboard", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    expect(await rosterWarning(ctx)).toBe(true);
  });

  it("does not apply a seat-level training mark to both dives on a two-site charter", async () => {
    const ctx = await advancedCharter();
    await ctx.db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null })
      .where(eq(tripRequirements.tripId, ctx.charter.id));
    const sites = await ctx.db
      .insert(diveSites)
      .values([
        {
          shopId: ctx.shop.id,
          name: "Training site A",
          slug: "training-site-a",
          minimumCertificationLevel: "open_water",
        },
        {
          shopId: ctx.shop.id,
          name: "Training site B",
          slug: "training-site-b",
          minimumCertificationLevel: "open_water",
        },
      ])
      .returning();
    if (!sites[0] || !sites[1]) throw new Error("test sites missing");
    await ctx.db.insert(tripDives).values(
      sites.map((site, index) => ({
        tripId: ctx.charter.id,
        diveNumber: index + 1,
        diveSiteId: site.id,
      })),
    );
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    await ctx.db
      .delete(tripDives)
      .where(and(eq(tripDives.tripId, ctx.charter.id), eq(tripDives.diveNumber, 2)));
    await ctx.db
      .update(tripsWithDeleted)
      .set({ plannedDives: 1 })
      .where(eq(tripsWithDeleted.id, ctx.charter.id));
    // One dive at one site identifies the site; two dives at two sites did not.
    expect(await levelCodes(ctx)).toEqual([]);
  });

  it("offers a sale a marked dive only where readiness would lower the site: one planned dive at one site (issue #3839)", async () => {
    const ctx = await advancedCharter();
    await ctx.db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null })
      .where(eq(tripRequirements.tripId, ctx.charter.id));
    const [siteA, siteB] = await ctx.db
      .insert(diveSites)
      .values([
        {
          shopId: ctx.shop.id,
          name: "Attribution site A",
          slug: "attribution-site-a-3839",
          minimumCertificationLevel: "open_water",
        },
        {
          shopId: ctx.shop.id,
          name: "Attribution site B",
          slug: "attribution-site-b-3839",
          minimumCertificationLevel: "open_water",
        },
      ])
      .returning({ id: diveSites.id });
    if (!siteA || !siteB) throw new Error("attribution sites missing");
    await teachesAndAboard(ctx);
    const markable = () =>
      markableTrainingDives(ctx.db, ctx.shop.id, ctx.course.personId, {
        id: ctx.charter.id,
        startsAt: ctx.charter.startsAt,
      });
    const setPlanned = (plannedDives: number) =>
      ctx.db
        .update(tripsWithDeleted)
        .set({ plannedDives })
        .where(eq(tripsWithDeleted.id, ctx.charter.id));

    // No site on the itinerary: nothing to attribute the mark to.
    await setPlanned(1);
    expect(await markable()).toEqual([]);
    // One planned dive at one site: the facts readiness lowers on.
    await ctx.db
      .insert(tripDives)
      .values({ tripId: ctx.charter.id, diveNumber: 1, diveSiteId: siteA.id });
    expect(await markable()).toHaveLength(1);
    const departure = { id: ctx.charter.id, startsAt: ctx.charter.startsAt };
    const asked = [
      { personId: ctx.owner, departure },
      { personId: ctx.course.personId, departure },
      { personId: ctx.course.personId, departure: { ...departure, id: ctx.course.tripId } },
      { personId: ctx.course.personId, departure },
    ];
    const batched = await markableTrainingDivesFor(ctx.db, ctx.shop.id, asked);
    expect(batched).toEqual([[], await markable(), [], await markable()]);
    const { shop: other } = await otherShop(ctx.db);
    expect((await markableTrainingDivesFor(ctx.db, other.id, asked)).flat()).toEqual([]);
    // Two planned dives on that one site: which one is the training dive? The
    // mark reaches only the default there, so the sale is offered
    // the course but reads the site's Open Water unlowered.
    await setPlanned(2);
    expect(await markable()).toHaveLength(1);
    expect(await trainingDiveReachOn(ctx.db, ctx.shop.id, ctx.charter.id)).toBe("default");
    // One planned dive again, but the itinerary names two sites.
    await setPlanned(1);
    await ctx.db
      .insert(tripDives)
      .values({ tripId: ctx.charter.id, diveNumber: 2, diveSiteId: siteB.id });
    expect(await markable()).toEqual([]);
    // The same two facts readiness reads: the seat's own mark lowers nothing here.
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
  });

  it("keeps the charter's level and warns when no instructor is aboard", async () => {
    const ctx = await advancedCharter();
    await roster(ctx, ctx.course.tripId, ctx.instructor, "instructor");
    await markSeat(ctx);
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("keeps the charter's level when the instructor aboard does not teach the session", async () => {
    const ctx = await advancedCharter();
    await roster(ctx, ctx.charter.id, ctx.instructor, "instructor");
    await ctx.db
      .delete(tripAssignments)
      .where(
        and(
          eq(tripAssignments.tripId, ctx.course.tripId),
          eq(tripAssignments.personId, ctx.instructor),
        ),
      );
    await markSeat(ctx);
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("keeps the charter's level when the session's instructor is aboard as the captain", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx, "captain");
    await markSeat(ctx);
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
  });

  it("keeps the charter's level when the instructor is aboard only as a divemaster", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx, "divemaster");
    await markSeat(ctx);
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
  });

  it("never lowers a level above what the course certifies", async () => {
    const ctx = await advancedCharter();
    await ctx.db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: "advanced_open_water" })
      .where(eq(tripRequirements.tripId, ctx.charter.id));
    await teachesAndAboard(ctx);
    await markSeat(ctx);
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
  });

  it.each([
    ["an intro session", { isIntroCourse: true }, true],
    ["a course that certifies no level", { certifiesLevel: null }, false],
    // No ratio is known for these, so the level is never lowered (fail closed).
    ["another agency's course", { agency: "SSI" }, false],
  ] as const)("never lowers the level for %s", async (_name, course, aboard) => {
    const ctx = await advancedCharter();
    await ctx.db.update(courses).set(course).where(eq(courses.id, ctx.course.courseId));
    await teachesAndAboard(ctx);
    await markSeat(ctx);
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    expect(await rosterWarning(ctx)).toBe(aboard);
  });

  it("never lowers the level for a continuing-education course: no ratio is known for it", async () => {
    const ctx = await continuingEdCharter();
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await levelCodes(ctx)).toEqual(["certification_insufficient"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("keeps the departure level for an Advanced course even when its prerequisite is blank", async () => {
    const ctx = await continuingEdCharter();
    await ctx.db
      .update(courses)
      .set({ minimumCertificationLevel: null })
      .where(eq(courses.id, ctx.course.courseId));
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await levelCodes(ctx)).toEqual(["certification_insufficient"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("does not relax a site's Advanced requirement for an unmodeled Advanced course", async () => {
    const ctx = await continuingEdCharter();
    await ctx.db
      .update(courses)
      .set({ minimumCertificationLevel: null })
      .where(eq(courses.id, ctx.course.courseId));
    await ctx.db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null })
      .where(eq(tripRequirements.tripId, ctx.charter.id));
    const [site] = await ctx.db
      .insert(diveSites)
      .values({
        shopId: ctx.shop.id,
        name: "Advanced training site",
        slug: "advanced-training-site",
        minimumCertificationLevel: "advanced_open_water",
      })
      .returning();
    if (!site) throw new Error("test site missing");
    await ctx.db
      .update(tripsWithDeleted)
      .set({ plannedDives: 1 })
      .where(eq(tripsWithDeleted.id, ctx.charter.id));
    await ctx.db
      .insert(tripDives)
      .values({ tripId: ctx.charter.id, diveNumber: 1, diveSiteId: site.id });
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await levelCodes(ctx)).toEqual(["certification_insufficient"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("does not credit an edited continuing-education template as an entry-level course", async () => {
    const ctx = await advancedCharter();
    await ctx.db
      .update(courses)
      .set({ sourceTemplateSlug: "deep-diver", certifiesLevel: "open_water" })
      .where(eq(courses.id, ctx.course.courseId));
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("does not assume an unclassified shop course is entry-level training", async () => {
    const ctx = await advancedCharter();
    await ctx.db
      .update(courses)
      .set({ sourceTemplateSlug: null, certifiesLevel: null })
      .where(eq(courses.id, ctx.course.courseId));
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("ignores an instructor who rostered themself on the charter", async () => {
    const ctx = await advancedCharter();
    await roster(ctx, ctx.course.tripId, ctx.instructor, "instructor");
    await roster(ctx, ctx.charter.id, ctx.instructor, "instructor", ctx.instructor);
    await markSeat(ctx);
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("ignores an instructor the crew count marked not aboard", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx);
    await markSeat(ctx);
    await seedRollCallEvidence(ctx.db, {
      shopId: ctx.shop.id,
      tripId: ctx.charter.id,
      ...crewSubject(ctx.instructor),
      recordedByPersonId: ctx.owner,
      status: "not_boarded",
      checkpoint: "departure",
      occurredAt: ctx.now,
    });
    expect(await levelCodes(ctx)).toEqual(["certification_missing"]);
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("does not count an excluded offline crew mark over a live ashore mark", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx);
    await seedRollCallEvidence(ctx.db, {
      shopId: ctx.shop.id,
      tripId: ctx.charter.id,
      ...crewSubject(ctx.instructor),
      recordedByPersonId: ctx.owner,
      status: "not_boarded",
      checkpoint: "departure",
      source: "live",
      occurredAt: ctx.now,
    });
    await seedRollCallEvidence(
      ctx.db,
      {
        shopId: ctx.shop.id,
        tripId: ctx.charter.id,
        ...crewSubject(ctx.instructor),
        recordedByPersonId: ctx.owner,
        status: "boarded",
        checkpoint: "departure",
        source: "offline",
        occurredAt: new Date(ctx.now.getTime() + 1000),
      },
      { observesPrevious: true },
    );
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1");
    try {
      const crew =
        (await trustedCrewOfTrips(ctx.db, ctx.shop.id, [ctx.charter.id])).get(ctx.charter.id) ?? [];
      expect(crew.some((member) => member.personId === ctx.instructor)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("has room for a marked dive only where the course has a known ratio and an instructor is aboard", async () => {
    const ctx = await advancedCharter();
    const pair = (
      course: Partial<{
        minimumLevel: "open_water" | null;
        certifiesLevel: "open_water" | "advanced_open_water" | null;
        intro: boolean;
        agency: string;
      }>,
    ) => ({
      departureTripId: ctx.charter.id,
      sessionTripId: ctx.course.tripId,
      course: {
        minimumLevel: null,
        certifiesLevel: "open_water" as const,
        intro: false,
        agency: "padi",
        ...course,
      },
    });
    const key = `${ctx.charter.id}:${ctx.course.tripId}`;
    const spare = async (p: ReturnType<typeof pair>) =>
      (await trainingDiveRoom(ctx.db, ctx.shop.id, [p])).get(key)?.spare;
    expect(await spare(pair({}))).toBe(false);
    await teachesAndAboard(ctx);
    expect(await spare(pair({}))).toBe(true);
    expect(await spare(pair({ intro: true }))).toBe(true);
    expect(await spare(pair({ minimumLevel: "open_water" }))).toBe(false);
    expect(await spare(pair({ certifiesLevel: "advanced_open_water" }))).toBe(false);
    expect(await spare(pair({ certifiesLevel: null }))).toBe(false);
    expect(await spare(pair({ agency: "NAUI" }))).toBe(false);
    expect(seatWithinRoom(undefined, "a")).toBe(false);
    expect(
      seatWithinRoom({ seated: new Set(["a"]), overRatio: new Set(), spare: false }, "a"),
    ).toBe(true);
    expect(
      seatWithinRoom({ seated: new Set(["a"]), overRatio: new Set(), spare: false }, "b"),
    ).toBe(false);
  });

  it("withholds roster, readiness, and candidate coverage when another marked course is unmodeled", async () => {
    const ctx = await advancedCharter();
    await ctx.db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null })
      .where(eq(tripRequirements.tripId, ctx.charter.id));
    const [site] = await ctx.db
      .insert(diveSites)
      .values({
        shopId: ctx.shop.id,
        name: "Mixed training site",
        slug: "mixed-training-site-2829",
        minimumCertificationLevel: "open_water",
      })
      .returning();
    if (!site) throw new Error("site missing");
    await ctx.db
      .update(tripsWithDeleted)
      .set({ plannedDives: 1 })
      .where(eq(tripsWithDeleted.id, ctx.charter.id));
    await ctx.db
      .insert(tripDives)
      .values({ tripId: ctx.charter.id, diveNumber: 1, diveSiteId: site.id });
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await rosterWarning(ctx)).toBe(true);
    expect(await levelCodes(ctx)).toEqual([]);

    const [deep] = await ctx.db
      .insert(courses)
      .values({
        shopId: ctx.shop.id,
        title: "Deep training",
        slug: "deep-unmodeled-2829",
        agency: "padi",
        minimumCertificationLevel: "open_water",
        certifiesLevel: "advanced_open_water",
      })
      .returning();
    if (!deep) throw new Error("course missing");
    const [session] = await ctx.db
      .insert(tripsWithDeleted)
      .values({
        shopId: ctx.shop.id,
        title: "Deep session",
        courseId: deep.id,
        startsAt: ctx.course.startsAt,
        endsAt: ctx.course.endsAt,
        capacity: 8,
      })
      .returning();
    if (!session) throw new Error("session missing");
    const diver = await createDiver(ctx.db, {
      shopId: ctx.shop.id,
      fullName: "Deep student",
      email: "deep-mixed-2829@example.com",
    });
    if (!diver) throw new Error("diver missing");
    const [enrollment] = await ctx.db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: ctx.shop.id,
        tripId: session.id,
        personId: diver.id,
      })
      .returning();
    if (!enrollment) throw new Error("enrollment missing");
    await roster(ctx, session.id, ctx.instructor, "instructor");
    await ctx.db.insert(bookings).values({
      bookedAs: "diver",
      shopId: ctx.shop.id,
      tripId: ctx.charter.id,
      personId: diver.id,
      trainingEnrollmentBookingId: enrollment.id,
      trainingMarkedAt: ctx.now,
      trainingMarkedByPersonId: ctx.owner,
    });

    expect(await rosterWarning(ctx)).toBe(false);
    expect(await levelCodes(ctx)).toContain("certification_missing");
    const pair = {
      departureTripId: ctx.charter.id,
      sessionTripId: ctx.course.tripId,
      course: {
        agency: "padi",
        minimumLevel: null,
        certifiesLevel: "open_water" as const,
        intro: false,
      },
    };
    const room = (await trainingDiveRoom(ctx.db, ctx.shop.id, [pair])).get(
      `${ctx.charter.id}:${ctx.course.tripId}`,
    );
    expect(room?.seated.has(ctx.seat.id)).toBe(false);
    expect(room?.spare).toBe(false);
    expect(room?.overRatio.has(ctx.seat.id)).toBe(false);
  });

  it("stops seating marks once the instructor's ratio is used up, even with a second mark on another seat", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    expect(await rosterWarning(ctx)).toBe(true);
    // Eight other marked seats of the same session fill the instructor's 8.
    const others = [];
    for (let i = 0; i < 8; i += 1) {
      const diver = await createDiver(ctx.db, {
        shopId: ctx.shop.id,
        fullName: `Ratio Diver ${i}`,
        email: `ratio-${i}-2731@example.com`,
      });
      if (!diver) throw new Error("diver setup failed");
      others.push(diver.id);
    }
    const marks = [];
    for (const personId of others) {
      const [row] = await ctx.db
        .insert(bookings)
        .values({
          bookedAs: "diver",
          shopId: ctx.shop.id,
          tripId: ctx.charter.id,
          personId,
          trainingEnrollmentBookingId: ctx.course.bookingId,
          trainingMarkedAt: new Date(ctx.now.getTime() - 60_000),
          trainingMarkedByPersonId: ctx.owner,
        })
        .returning({ id: bookings.id });
      if (row) marks.push(row.id);
    }
    expect(marks).toHaveLength(8);
    // The earlier eight take the room; the ninth (the fixture's seat) is out.
    expect(await rosterWarning(ctx)).toBe(false);
  });

  it("keeps mixed-course candidate room conservative and admits a diver whose card already clears", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx);
    expect(await markSeat(ctx)).toMatchObject({ ok: true });
    await ctx.db
      .update(tripsWithDeleted)
      .set({ capacity: 20 })
      .where(eq(tripsWithDeleted.id, ctx.course.tripId));

    // Six more OW marks make seven older, looser marks before the later DSD
    // mark, reproducing the order-dependent over-credit case.
    for (let i = 0; i < 6; i += 1) {
      const diver = await createDiver(ctx.db, {
        shopId: ctx.shop.id,
        fullName: `Mixed OW Diver ${i}`,
        email: `mixed-ow-${i}-3043@example.com`,
      });
      if (!diver) throw new Error("mixed OW diver missing");
      const [enrollment] = await ctx.db
        .insert(bookings)
        .values({
          bookedAs: "diver",
          shopId: ctx.shop.id,
          tripId: ctx.course.tripId,
          personId: diver.id,
        })
        .returning({ id: bookings.id });
      if (!enrollment) throw new Error("mixed OW enrollment missing");
      await ctx.db.insert(bookings).values({
        bookedAs: "diver",
        shopId: ctx.shop.id,
        tripId: ctx.charter.id,
        personId: diver.id,
        trainingEnrollmentBookingId: enrollment.id,
        trainingMarkedAt: new Date(ctx.now.getTime() + (i + 1) * 1_000),
        trainingMarkedByPersonId: ctx.owner,
      });
    }

    const dsdDiver = await createDiver(ctx.db, {
      shopId: ctx.shop.id,
      fullName: "Mixed DSD Diver",
      email: "mixed-dsd-3043@example.com",
    });
    const candidate = await createDiver(ctx.db, {
      shopId: ctx.shop.id,
      fullName: "Mixed OW Candidate",
      email: "mixed-ow-3043@example.com",
    });
    if (!dsdDiver || !candidate) throw new Error("mixed-course divers missing");

    const [dsdCourse] = await ctx.db
      .insert(courses)
      .values({
        shopId: ctx.shop.id,
        title: "Mixed DSD Course",
        slug: "mixed-dsd-course-3043",
        agency: "padi",
        minimumCertificationLevel: null,
        certifiesLevel: null,
        isIntroCourse: true,
      })
      .returning({ id: courses.id });
    if (!dsdCourse) throw new Error("DSD course missing");
    const [dsdSession] = await ctx.db
      .insert(tripsWithDeleted)
      .values({
        shopId: ctx.shop.id,
        title: "Mixed DSD Session",
        courseId: dsdCourse.id,
        startsAt: ctx.course.startsAt,
        endsAt: ctx.course.endsAt,
        capacity: 10,
      })
      .returning({ id: tripsWithDeleted.id });
    if (!dsdSession) throw new Error("DSD session missing");
    await roster(ctx, dsdSession.id, ctx.instructor, "instructor");

    const [dsdEnrollment] = await ctx.db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: ctx.shop.id,
        tripId: dsdSession.id,
        personId: dsdDiver.id,
      })
      .returning({ id: bookings.id });
    const [dsdSeat] = await ctx.db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: ctx.shop.id,
        tripId: ctx.charter.id,
        personId: dsdDiver.id,
        trainingEnrollmentBookingId: dsdEnrollment?.id,
        trainingMarkedAt: new Date(ctx.now.getTime() + 60_000),
        trainingMarkedByPersonId: ctx.owner,
      })
      .returning({ id: bookings.id });
    if (!dsdEnrollment || !dsdSeat) throw new Error("DSD marks missing");

    // A candidate's same PADI Open Water session is valid, but DSD + the
    // existing OW mark already use this instructor's conservative 2:1 room.
    const [candidateEnrollment] = await ctx.db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: ctx.shop.id,
        tripId: ctx.course.tripId,
        personId: candidate.id,
      })
      .returning({ id: bookings.id });
    if (!candidateEnrollment) throw new Error("candidate enrollment missing");
    const departureMarks = await ctx.db
      .select({ id: bookings.id, enrollmentId: bookings.trainingEnrollmentBookingId })
      .from(bookings)
      .where(eq(bookings.tripId, ctx.charter.id));
    expect(departureMarks.filter((row) => row.enrollmentId !== null)).toHaveLength(8);
    expect(await markableTrainingDives(ctx.db, ctx.shop.id, candidate.id, ctx.charter)).toEqual([]);
    const owRoom = (
      await trainingDiveRoom(ctx.db, ctx.shop.id, [
        {
          departureTripId: ctx.charter.id,
          sessionTripId: ctx.course.tripId,
          course: {
            agency: "padi",
            minimumLevel: null,
            certifiesLevel: "open_water",
            intro: false,
          },
        },
      ])
    ).get(`${ctx.charter.id}:${ctx.course.tripId}`);
    expect(owRoom?.seated.has(ctx.seat.id)).toBe(true);
    expect(owRoom?.seated.has(dsdSeat.id)).toBe(true);
    expect(owRoom?.seated.size).toBe(2);
    expect(owRoom?.overRatio.size).toBe(6);
    expect(owRoom?.spare).toBe(false);

    // Booking is not refused because the verified OW card already meets the
    // OW site gate. This is the explicit card path (not a training-mark effect).
    await ctx.db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null })
      .where(eq(tripRequirements.tripId, ctx.charter.id));
    await ctx.db
      .update(tripsWithDeleted)
      .set({ plannedDives: 1 })
      .where(eq(tripsWithDeleted.id, ctx.charter.id));
    const [site] = await ctx.db
      .insert(diveSites)
      .values({
        shopId: ctx.shop.id,
        name: "Mixed training site",
        slug: "mixed-training-site-3043",
        minimumCertificationLevel: "open_water",
      })
      .returning({ id: diveSites.id });
    if (!site) throw new Error("mixed training site missing");
    await ctx.db.insert(tripDives).values({
      tripId: ctx.charter.id,
      diveNumber: 1,
      diveSiteId: site.id,
    });
    await ctx.db.insert(cards).values({
      reviewedAt: nowDate(),
      reviewedByPersonId: candidate.id,
      kind: "level",
      shopId: ctx.shop.id,
      personId: candidate.id,
      agency: "padi",
      level: "open_water",
      identifier: "OW-MIXED-3043",
      status: "verified",
    });
    const outcome = await createBooking(ctx.db, {
      actor: "staff",
      shopId: ctx.shop.id,
      tripId: ctx.charter.id,
      personId: candidate.id,
    });
    expect(outcome).toMatchObject({ ok: true, personId: candidate.id });
    if (!outcome.ok) return;
    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, outcome.bookingId);
    expect(readiness?.status).toBe("ready");
    expect(readiness?.blockers).toEqual([]);
  });

  it("changes nothing on a mark that no longer stands", async () => {
    const ctx = await advancedCharter();
    await teachesAndAboard(ctx);
    await markSeat(ctx);
    await cancelBooking(ctx.db, ctx.shop.id, ctx.course.bookingId);
    const codes = await seatBlockerCodes(ctx);
    expect(codes).toContain("training_mark_invalid");
    expect(codes).toContain("certification_missing");
  });

  describe("admission agrees with readiness", () => {
    it("refuses the enrolled student whether or not the course's instructor is aboard: no ratio is known", async () => {
      const ctx = await continuingEdCharter();
      await teachesAndAboard(ctx);
      await cancelBooking(ctx.db, ctx.shop.id, ctx.seat.id);
      expect(
        await createBooking(ctx.db, {
          actor: "staff",
          shopId: ctx.shop.id,
          tripId: ctx.charter.id,
          personId: ctx.course.personId,
        }),
      ).toMatchObject({ ok: false, reason: "trip_prerequisite" });
    });

    it("refuses a carded Open Water diver with no enrollment, instructor aboard or not", async () => {
      const ctx = await continuingEdCharter();
      await teachesAndAboard(ctx);
      const stranger = await createDiver(ctx.db, {
        shopId: ctx.shop.id,
        fullName: "Odile Fins",
        email: "odile-2731@example.com",
      });
      if (!stranger) throw new Error("diver setup failed");
      await ctx.db.insert(cards).values({
        reviewedAt: nowDate(),
        reviewedByPersonId: stranger.id,
        kind: "level",
        shopId: ctx.shop.id,
        personId: stranger.id,
        agency: "padi",
        level: "open_water",
        identifier: "OW-ODILE",
        status: "verified",
      });
      expect(
        await createBooking(ctx.db, {
          actor: "staff",
          shopId: ctx.shop.id,
          tripId: ctx.charter.id,
          personId: stranger.id,
        }),
      ).toMatchObject({ ok: false, reason: "trip_prerequisite" });
    });
  });
});
