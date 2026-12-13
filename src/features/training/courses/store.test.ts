// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { COURSE_TEMPLATES } from "@/content/course-templates";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  cards,
  courses,
  peopleWithRemoved,
  tripAssignments,
  tripRequirements,
} from "@/db/schema/index";
import { courseTemplateDisplayTitle } from "@/db/seed/catalog";
import { createTrip, getTripWithBooked, listStaff, setTripCrew } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { wholeCard } from "@/test/whole-card";
import { editCourse, listActiveCourses, setCourseVisibility } from "./store";
import { createCourse } from "./store.test-support";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

/**
 * The seeded demo has a real instructor calendar. Keep synthetic course
 * sessions outside it so these tests exercise course admission rules, not the
 * intentionally shared-crew overlap guard.
 *
 * 180 days, not 45. The seed schedules departures out to day 75, and these
 * sessions start at *the current time of day* 45 days out — so as the wall
 * clock advanced, that four-hour window swept across the seeded calendar and
 * the instructor assignment started failing on an overlap, at some hours of the
 * day and not others. Anything past day 75 and short of the one year-out row
 * is clear no matter what time the suite runs.
 */
const OPEN_TEST_SESSION_OFFSET_MS = 180 * 24 * 60 * 60 * 1000;

async function courseContext() {
  const { db, shop } = ctx;
  const sessions = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const discover = sessions.find((session) => session.course?.title === "Discover Scuba Diving");
  if (!discover) throw new Error("discover session missing");
  return { db, shop, discover };
}

describe("course catalog and sessions (in-memory PGlite)", () => {
  it("seeds every published course template into the catalog, under its own name", async () => {
    const { db, shop } = ctx;
    const catalog = await listActiveCourses(db, shop.id);

    // The demo keeps one legacy SSI Nitrox row that predates the published
    // template list. Every published template must still be represented.
    expect(catalog.filter((course) => course.sourceTemplateSlug)).toHaveLength(
      COURSE_TEMPLATES.length,
    );
    for (const template of COURSE_TEMPLATES) {
      // Read from the seed's own rule rather than restated here. This used to
      // carry its own copy of the `ssi-open-water-diver` exception, which was
      // fine while there was one — three agencies later, a second copy of the
      // disambiguation rule is a test that can pass while disagreeing with the
      // thing it is testing.
      const displayTitle = courseTemplateDisplayTitle(template);
      expect(
        catalog.find((course) => course.sourceTemplateSlug === template.slug),
        `${template.slug} is missing from the seeded catalog`,
      ).toEqual(
        expect.objectContaining({
          agency: template.agency,
          title: displayTitle,
          minimumCertificationLevel: template.minimumCertificationLevel,
        }),
      );
    }
  });

  it("admits an uncertified participant to an instructor-staffed Discover Scuba session", async () => {
    const { db, shop, discover } = await courseContext();
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: discover.id,
      fullName: "Nora Quinn",
      email: "nora@example.com",
    });
    expect(outcome).toMatchObject({ ok: true, personName: "Nora Quinn" });
  });

  it("fails closed when an instructor-led session loses its instructor", async () => {
    const { db, shop, discover } = await courseContext();
    await db.delete(tripAssignments).where(eq(tripAssignments.tripId, discover.id));
    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: discover.id,
        fullName: "Nora Quinn",
        email: "nora@example.com",
      }),
    ).resolves.toEqual({ ok: false, reason: "course_unstaffed" });
  });

  /**
   * Stands up a solo-instructor session on `courseTitle` with capacity well
   * above any ratio cap, so the only thing that can ever refuse a booking is
   * the ratio itself. `crew` defaults to one instructor.
   */
  async function ratioSession(
    db: AppDb,
    shopId: string,
    courseTitle: string,
    options: { capacity: number; withAssistant?: boolean; slug?: string },
  ) {
    const [course] = await db
      .select()
      .from(courses)
      .where(and(eq(courses.shopId, shopId), eq(courses.title, courseTitle)));
    if (!course) throw new Error(`${courseTitle} course missing`);
    const staff = await listStaff(db, shopId);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded instructor missing");
    const assistant = staff.find(
      (entry) => entry.roles.includes("divemaster") && !entry.roles.includes("instructor"),
    );
    if (options.withAssistant && !assistant) throw new Error("seeded divemaster missing");

    const trip = await createTrip(db, {
      shopId,
      courseId: course.id,
      title: `${courseTitle} — ratio test session`,
      startsAt: new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS),
      endsAt: new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS + 4 * 60 * 60 * 1000),
      capacity: options.capacity,
      plannedDives: 2,
    });
    if (!trip) throw new Error("failed to create ratio test trip");
    const crew = [
      instructor.person.id,
      ...(options.withAssistant && assistant ? [assistant.person.id] : []),
    ];
    const staffed = await setTripCrew(db, shopId, trip.id, crew);
    if (!staffed) throw new Error("failed to assign crew");
    return trip;
  }

  /** Books `count` divers onto `tripId`, asserting every one is accepted. */
  async function fillSeats(db: AppDb, shopId: string, tripId: string, count: number, tag: string) {
    for (let i = 0; i < count; i++) {
      const outcome = await createBooking(db, {
        actor: "staff",
        shopId,
        tripId,
        fullName: `${tag} Diver ${i}`,
        email: `${tag.toLowerCase().replace(/\s+/g, "-")}-diver-${i}@example.com`,
      });
      expect(outcome).toMatchObject({ ok: true });
    }
  }

  // PADI's published entry-level in-water ratio (H-20260724-certification-levels-agency-rules, src/lib/training/course-ratios.ts):
  // 8 students per solo instructor, no certified assistant. Open Water training
  // dives, *not* DSD — see the intro-session test below for that stricter cap.
  it("caps an entry-level session's bookings at the instructor ratio, independent of trip capacity", async () => {
    const { db, shop } = await courseContext();
    // capacity 20 is well above the 8-seat ratio cap, so capacity never binds first
    const trip = await ratioSession(db, shop.id, "Open Water Diver", { capacity: 20 });
    await fillSeats(db, shop.id, trip.id, 8, "Ratio");

    // The 9th booking exceeds the solo instructor's 8-seat ratio, even though
    // the trip's own capacity (20) still has room.
    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Ratio Diver 9",
        email: "ratio-diver-9@example.com",
      }),
    ).resolves.toEqual({ ok: false, reason: "course_ratio_full" });
  });

  // DOM-H2 + HD-6: a Discover Scuba session is uncertified people breathing
  // compressed gas for the first time. It gates at PADI's Instructor Manual
  // open-water DSD figure — 2 students per instructor — not at the Open Water
  // 8/12 numbers the gate used to certify it as compliant under.
  it("caps an intro (Discover Scuba) session at two students per instructor", async () => {
    const { db, shop } = await courseContext();
    // capacity 20 is well above the 2-seat ratio cap, so capacity never binds
    // first, and a solo instructor would seat 8 under the Open Water figure.
    const trip = await ratioSession(db, shop.id, "Discover Scuba Diving", { capacity: 20 });
    await fillSeats(db, shop.id, trip.id, 2, "DSD");

    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "DSD Diver 3",
        email: "dsd-diver-3@example.com",
      }),
    ).resolves.toEqual({ ok: false, reason: "course_ratio_full" });
  });

  it("never lets a certified assistant buy an intro session a third seat", async () => {
    const { db, shop } = await courseContext();
    // A divemaster aboard raises an Open Water session to 10; on a DSD it buys
    // nothing at all — PADI publishes no DSD assistant bonus. This is the exact
    // overload the old gate waved through.
    const trip = await ratioSession(db, shop.id, "Discover Scuba Diving", {
      capacity: 20,
      withAssistant: true,
    });
    await fillSeats(db, shop.id, trip.id, 2, "DSD Assisted");

    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "DSD Assisted Diver 3",
        email: "dsd-assisted-diver-3@example.com",
      }),
    ).resolves.toEqual({ ok: false, reason: "course_ratio_full" });
  });

  // DATA-L2: `courses.agency` is plain text, so a shop that types "PADI" must
  // not silently lose the ratio cap the lowercase spelling gets.
  it("still ratio-gates a session whose agency was typed 'PADI'", async () => {
    const { db, shop } = await courseContext();
    await db
      .update(courses)
      .set({ agency: "PADI" })
      .where(and(eq(courses.shopId, shop.id), eq(courses.title, "Discover Scuba Diving")));
    const trip = await ratioSession(db, shop.id, "Discover Scuba Diving", { capacity: 20 });
    await fillSeats(db, shop.id, trip.id, 2, "Cased");

    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Cased Diver 3",
        email: "cased-diver-3@example.com",
      }),
    ).resolves.toEqual({ ok: false, reason: "course_ratio_full" });
  });

  it("does not ratio-gate a continuing-education course (a verified card already gates it)", async () => {
    const { db, shop } = await courseContext();
    const [aowCourse] = await db
      .insert(courses)
      .values({
        shopId: shop.id,
        title: "Advanced Open Water — ratio test",
        slug: "advanced-open-water-ratio-test",
        // Set by the certifying agency (schema.ts) — this is what gates the
        // booking, not trip_requirements, which merely inherits it at trip
        // creation (insertTripInstance).
        minimumCertificationLevel: "open_water",
      })
      .returning();
    if (!aowCourse) throw new Error("failed to create AOW test course");
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded instructor missing");

    const trip = await createTrip(db, {
      shopId: shop.id,
      courseId: aowCourse.id,
      title: "AOW ratio test session",
      startsAt: new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS),
      endsAt: new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS + 4 * 60 * 60 * 1000),
      capacity: 20,
      plannedDives: 2,
    });
    if (!trip) throw new Error("failed to create AOW ratio test trip");
    const staffed = await setTripCrew(db, shop.id, trip.id, [instructor.person.id]);
    if (!staffed) throw new Error("failed to assign instructor");

    // No card on file, so every attempt fails on the prerequisite gate, never
    // the ratio gate — confirming the ratio cap is scoped to entry-level only.
    for (let i = 0; i < 9; i++) {
      const outcome = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: `AOW Ratio Diver ${i}`,
        email: `aow-ratio-diver-${i}@example.com`,
      });
      expect(outcome).toEqual({ ok: false, reason: "course_prerequisite" });
    }
  });

  // H-20260724-certification-levels-agency-rules option B: a course's minimum age is enforced only for a diver who
  // actually has a date of birth on file, and is measured on the day the
  // course runs rather than the day it's booked.
  describe("course minimum age", () => {
    async function ageContext(minimumAge: number, startsAt: Date) {
      const { db, shop } = await courseContext();
      const [course] = await db
        .insert(courses)
        .values({
          shopId: shop.id,
          title: `Age-gated course ${startsAt.getTime()}`,
          slug: `age-gated-course-${startsAt.getTime()}`,
          minimumAge,
        })
        .returning();
      if (!course) throw new Error("failed to create age-gated course");
      const staff = await listStaff(db, shop.id);
      const instructor = staff.find((entry) => entry.roles.includes("instructor"));
      if (!instructor) throw new Error("seeded instructor missing");
      const trip = await createTrip(db, {
        shopId: shop.id,
        courseId: course.id,
        title: "Age gate session",
        startsAt,
        endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
        capacity: 8,
        plannedDives: 2,
      });
      if (!trip) throw new Error("failed to create age-gate trip");
      await setTripCrew(db, shop.id, trip.id, [instructor.person.id]);
      return { db, shop, trip };
    }

    /** A diver already on file, so the booking reuses the row carrying the DOB. */
    async function diverWithDob(db: AppDb, shopId: string, dob: string | null, email: string) {
      const [person] = await db
        .insert(peopleWithRemoved)
        .values({ shopId, fullName: `Age Diver ${email}`, email, dateOfBirth: dob })
        .returning();
      if (!person) throw new Error("failed to insert age-test diver");
      return person;
    }

    it("fails open for a diver with no date of birth on file", async () => {
      const startsAt = new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS);
      const { db, shop, trip } = await ageContext(15, startsAt);
      const person = await diverWithDob(db, shop.id, null, "no-dob@example.com");
      await expect(
        createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: trip.id,
          personId: person.id,
        }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("fails open for a brand-new walk-in, who has no date on file yet", async () => {
      const startsAt = new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS);
      const { db, shop, trip } = await ageContext(15, startsAt);
      await expect(
        createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: trip.id,
          fullName: "Walk In",
          email: "walk-in-age@example.com",
        }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("refuses a diver under the minimum age on the course date", async () => {
      const startsAt = new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS);
      const { db, shop, trip } = await ageContext(15, startsAt);
      const tenYearsAgo = new Date(nowMs() - 10 * 365.25 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const person = await diverWithDob(db, shop.id, tenYearsAgo, "too-young@example.com");
      await expect(
        createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: trip.id,
          personId: person.id,
        }),
      ).resolves.toEqual({ ok: false, reason: "course_min_age" });
    });

    it("admits a diver who is old enough", async () => {
      const startsAt = new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS);
      const { db, shop, trip } = await ageContext(15, startsAt);
      const thirtyYearsAgo = new Date(nowMs() - 30 * 365.25 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const person = await diverWithDob(db, shop.id, thirtyYearsAgo, "old-enough@example.com");
      await expect(
        createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: trip.id,
          personId: person.id,
        }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("does not refuse an anonymous public booking on someone else's date of birth", async () => {
      // Refusing here would answer "is the holder of this address under N?" to
      // anyone who can guess an address — a disclosure about a minor, to an
      // unauthenticated caller, and unsound besides: the public form never
      // proves the submitter is the person on file for that email (H-20260724-one-person-per-email).
      const startsAt = new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS);
      const { db, shop, trip } = await ageContext(15, startsAt);
      const tenYearsAgo = new Date(nowMs() - 10 * 365.25 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const person = await diverWithDob(db, shop.id, tenYearsAgo, "public-probe@example.com");

      // Staff path still refuses...
      await expect(
        createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: trip.id,
          personId: person.id,
        }),
      ).resolves.toEqual({ ok: false, reason: "course_min_age" });
      // ...the public path books, and the under-age seat is caught by the
      // readiness blocker instead of by a refusal that leaks.
      await expect(
        createBooking(db, {
          shopId: shop.id,
          tripId: trip.id,
          actor: "public",
          fullName: "Age Diver public-probe@example.com",
          email: "public-probe@example.com",
        }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("refuses a known diver too young for an age-gated course, by the real gate rather than the fail-open one", async () => {
      const startsAt = new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS);
      const { db, shop, trip } = await ageContext(15, startsAt);
      const tenYearsAgo = new Date(nowMs() - 10 * 365.25 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const person = await diverWithDob(db, shop.id, tenYearsAgo, "too-young@example.com");

      await expect(
        createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: trip.id,
          personId: person.id,
        }),
      ).resolves.toEqual({ ok: false, reason: "course_min_age" });
      // A refused booking seats nobody.
      const roster = await getTripWithBooked(db, shop.id, trip.id);
      expect(roster?.booked).toBe(0);
    });

    it("measures age on the course date, so a birthday before it admits the diver", async () => {
      // Turns 15 in ~40 days; the session runs ~100 days out, after that.
      const startsAt = new Date(nowMs() + 100 * 24 * 60 * 60 * 1000);
      const { db, shop, trip } = await ageContext(15, startsAt);
      const turns15Soon = new Date(nowMs() - (15 * 365.25 - 40) * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const person = await diverWithDob(db, shop.id, turns15Soon, "birthday-first@example.com");
      await expect(
        createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: trip.id,
          personId: person.id,
        }),
      ).resolves.toMatchObject({ ok: true });
    });
  });

  // The sourced ratio (src/lib/training/course-ratios.ts) is a PADI figure; DiveDay does
  // not have an independently-sourced SSI (or other agency) number, so the
  // gate must not apply PADI's ratio to a course whose own agency isn't PADI.
  it("does not ratio-gate an ungated course from a non-PADI agency", async () => {
    const { db, shop } = await courseContext();
    const [ssiCourse] = await db
      .insert(courses)
      .values({
        shopId: shop.id,
        title: "SSI Open Water — ratio test",
        slug: "ssi-open-water-ratio-test",
        agency: "ssi",
        // Ungated, same as PADI's Open Water/DSD — but no PADI ratio applies.
        minimumCertificationLevel: null,
      })
      .returning();
    if (!ssiCourse) throw new Error("failed to create SSI test course");
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded instructor missing");

    const trip = await createTrip(db, {
      shopId: shop.id,
      courseId: ssiCourse.id,
      title: "SSI ratio test session",
      startsAt: new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS),
      endsAt: new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS + 4 * 60 * 60 * 1000),
      capacity: 10, // above the PADI ratio (8) that must NOT apply here
      plannedDives: 2,
    });
    if (!trip) throw new Error("failed to create SSI ratio test trip");
    const staffed = await setTripCrew(db, shop.id, trip.id, [instructor.person.id]);
    if (!staffed) throw new Error("failed to assign instructor");

    // All 10 succeed — a solo instructor would be ratio-capped at 8 under the
    // PADI figure, but this course isn't PADI's, so only capacity (10) binds.
    for (let i = 0; i < 10; i++) {
      const outcome = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: `SSI Ratio Diver ${i}`,
        email: `ssi-ratio-diver-${i}@example.com`,
      });
      expect(outcome).toMatchObject({ ok: true });
    }
    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "SSI Ratio Diver 10",
        email: "ssi-ratio-diver-10@example.com",
      }),
    ).resolves.toEqual({ ok: false, reason: "trip_full" });
  });

  // The other half of that scoping (DOM-H2): the DSD figure's *rationale* —
  // people with zero prior water time — is agency-independent, so it applies to
  // an SSI Try Scuba exactly as it does to a PADI DSD. Scoped to PADI, this
  // session had no ratio at all and the boat's capacity was the only thing
  // between one instructor and a dozen first-timers.
  it("ratio-gates a non-PADI intro course at the same 2 per instructor", async () => {
    const { db, shop } = await courseContext();
    const [ssiIntro] = await db
      .insert(courses)
      .values({
        shopId: shop.id,
        title: "SSI Try Scuba — ratio test",
        slug: "ssi-try-scuba-ratio-test",
        agency: "ssi",
        isIntroCourse: true,
        minimumCertificationLevel: null,
      })
      .returning();
    if (!ssiIntro) throw new Error("failed to create SSI intro test course");
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded instructor missing");

    const trip = await createTrip(db, {
      shopId: shop.id,
      courseId: ssiIntro.id,
      title: "SSI Try Scuba ratio test session",
      startsAt: new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS),
      endsAt: new Date(nowMs() + OPEN_TEST_SESSION_OFFSET_MS + 4 * 60 * 60 * 1000),
      capacity: 12, // six times the ratio cap, so only the ratio can bind
      plannedDives: 2,
    });
    if (!trip) throw new Error("failed to create SSI intro ratio test trip");
    const staffed = await setTripCrew(db, shop.id, trip.id, [instructor.person.id]);
    if (!staffed) throw new Error("failed to assign instructor");
    await fillSeats(db, shop.id, trip.id, 2, "SSI Intro");

    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "SSI Intro Diver 3",
        email: "ssi-intro-diver-3@example.com",
      }),
    ).resolves.toEqual({ ok: false, reason: "course_ratio_full" });
  });

  it("inherits an Advanced course baseline and requires a verified Open Water card at enrollment", async () => {
    const { db, shop } = await courseContext();
    const course = await createCourse(db, {
      shopId: shop.id,
      title: "Advanced Open Water — Weekend",
      minimumCertificationLevel: "open_water",
    });
    if (!course) throw new Error("course not created");
    const session = await createTrip(db, {
      shopId: shop.id,
      courseId: course.id,
      title: "Advanced Open Water — July weekend",
      startsAt: new Date("2030-07-20T13:00:00.000Z"),
      endsAt: new Date("2030-07-20T17:00:00.000Z"),
      capacity: 4,
    });
    if (!session) throw new Error("session not created");
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("instructor missing");
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: session.id, personId: instructor.person.id });

    const stored = await getTripWithBooked(db, shop.id, session.id);
    expect(stored?.course?.id).toBe(course.id);

    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: session.id,
        fullName: "Nora Quinn",
        email: "nora@example.com",
      }),
    ).resolves.toEqual({ ok: false, reason: "course_prerequisite" });

    await expect(
      createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: session.id,
        fullName: "Priya Sharma",
        email: "priya.sharma@mail.example",
      }),
    ).resolves.toMatchObject({ ok: true, personName: "Priya Sharma" });

    const active = await listActiveCourses(db, shop.id);
    expect(active.map((entry) => entry.title)).toContain("Advanced Open Water — Weekend");

    // A shop sets only its two prices; the agency owns the rest, so an update
    // never rewrites the title or the prerequisite card.
    const updated = await editCourse(db, shop.id, course.id, {
      priceCents: 49900,
      eLearningPriceCents: 21000,
    });
    expect(updated).toMatchObject({
      title: "Advanced Open Water — Weekend",
      minimumCertificationLevel: "open_water",
      priceCents: 49900,
      eLearningPriceCents: 21000,
    });
    expect((await setCourseVisibility(db, shop.id, course.id, false))?.isActive).toBe(false);
    expect((await listActiveCourses(db, shop.id)).some((entry) => entry.id === course.id)).toBe(
      false,
    );
    expect((await setCourseVisibility(db, shop.id, course.id, true))?.isActive).toBe(true);
  });

  it("lets a shop say whether a course runs on nitrox, defaulting to yes", async () => {
    // Whether a course is taught on enriched air is the shop's own call about
    // its own gas, so it sits in `CoursePatch` beside the prices rather than
    // with the agency facts the catalog owns. The column defaults true, so
    // every course that existed before it did keeps behaving as it did.
    const { db, shop } = await courseContext();
    const course = await createCourse(db, {
      shopId: shop.id,
      title: "Deep Diver — nitrox test",
      minimumCertificationLevel: "advanced_open_water",
    });
    if (!course) throw new Error("course not created");
    expect(course.nitroxCompatible).toBe(true);

    const offAir = await editCourse(db, shop.id, course.id, {
      priceCents: 42500,
      eLearningPriceCents: null,
      nitroxCompatible: false,
    });
    expect(offAir?.nitroxCompatible).toBe(false);
    // And back, from the same control — never a one-way switch.
    const backOn = await editCourse(db, shop.id, course.id, {
      priceCents: 42500,
      eLearningPriceCents: null,
      nitroxCompatible: true,
    });
    expect(backOn?.nitroxCompatible).toBe(true);
  });

  it("seeds an air-only answer for every course a student takes with no card", async () => {
    // The seeded catalog mirrors the migration's own backfill rule, so a fresh
    // demo and a migrated shop agree: a taster, and anything open to
    // uncertified divers, runs on air. Nobody on those holds the verified
    // nitrox card a fill needs, so offering the box would advertise a fill the
    // course cannot give.
    const { db, shop } = await courseContext();
    const catalog = await listActiveCourses(db, shop.id);
    for (const entry of catalog) {
      const runsOnAir = entry.isIntroCourse || entry.minimumCertificationLevel === null;
      expect({ title: entry.title, nitrox: entry.nitroxCompatible }).toEqual({
        title: entry.title,
        nitrox: !runsOnAir,
      });
    }
    // Both shapes are actually present, or the loop above proves nothing.
    expect(catalog.some((entry) => entry.nitroxCompatible)).toBe(true);
    expect(catalog.some((entry) => !entry.nitroxCompatible)).toBe(true);
  });

  it("names the entry-level courses that must ship air-only, rather than trusting the rule", async () => {
    const { db, shop } = await courseContext();
    const byTitle = new Map(
      (await listActiveCourses(db, shop.id)).map((entry) => [entry.title, entry]),
    );
    for (const title of [
      "Discover Scuba Diving",
      "Open Water Diver",
      "Try Scuba",
      "SSI Open Water Diver",
    ]) {
      expect({ title, nitrox: byTitle.get(title)?.nitroxCompatible }).toEqual({
        title,
        nitrox: false,
      });
    }
    // And the course that is *about* enriched air is not swept up with them.
    expect(byTitle.get("Nitrox Diver")?.nitroxCompatible).toBe(true);
  });

  /**
   * The prerequisite gate is a **card** check, not a level check: the diver's
   * card has to be verified, not past its refresher-due date, and still on the
   * record. (Cards do not expire — glossary; `expires_at` is the shop-set
   * refresher-due date, and a card past it stops satisfying readiness until
   * the diver refreshes.) Every other prerequisite test above refuses a diver
   * with no card at all, which only ever proves the gate notices an empty list
   * — it would pass just as happily against a gate that admitted any card of
   * the right level whatever its state. These cases hold the difference,
   * because each of them is a real desk situation that ends with an
   * under-qualified diver in the water: someone who typed their own level into
   * the booking form, a diver whose refresher came due since the shop last saw
   * them, and a record staff deliberately pulled.
   *
   * Deliberately fails closed, unlike the minimum-age gate next door (H-20260724-certification-levels-agency-rules):
   * staff capture and verify a card, and *then* the same form admits the
   * diver. Capacity is never reserved on a self-assertion.
   */
  describe("course prerequisite reads the card's state, not just its level", () => {
    /** An Open-Water-gated session with an instructor on it. */
    async function gatedSession(db: AppDb, shopId: string) {
      const course = await createCourse(db, {
        shopId,
        title: "Advanced Open Water — card states",
        minimumCertificationLevel: "open_water",
      });
      if (!course) throw new Error("course not created");
      const session = await createTrip(db, {
        shopId,
        courseId: course.id,
        title: "Advanced Open Water — card-state session",
        startsAt: new Date("2030-07-20T13:00:00.000Z"),
        endsAt: new Date("2030-07-20T17:00:00.000Z"),
        capacity: 8,
      });
      if (!session) throw new Error("session not created");
      const staff = await listStaff(db, shopId);
      const instructor = staff.find((entry) => entry.roles.includes("instructor"));
      if (!instructor) throw new Error("instructor missing");
      // Assigned directly, like the Advanced-baseline test above: this session
      // sits on a fixed 2030 date and the crew-overlap guard is not what these
      // cases are about.
      await db
        .insert(tripAssignments)
        .values({ shopId: shopId, tripId: session.id, personId: instructor.person.id });
      return session;
    }

    /** A diver already on file, carrying exactly one Open Water card in some state. */
    async function diverHoldingCard(
      db: AppDb,
      shopId: string,
      slug: string,
      card: Partial<typeof cards.$inferInsert> = {},
    ) {
      const [person] = await db
        .insert(peopleWithRemoved)
        .values({ shopId, fullName: `Card Diver ${slug}`, email: `card-${slug}@example.com` })
        .returning();
      if (!person) throw new Error("failed to insert card-state diver");
      await db.insert(cards).values(
        wholeCard({
          kind: "level",
          shopId,
          personId: person.id,
          agency: "padi",
          level: "open_water",
          identifier: `CARD-${slug.toUpperCase()}`,
          status: "verified",
          ...card,
        }),
      );
      return person;
    }

    async function enroll(db: AppDb, shopId: string, tripId: string, personId: string) {
      return createBooking(db, { actor: "staff", shopId, tripId, personId });
    }

    it("refuses a pending card of a sufficient level — a claim is not a clearance", async () => {
      const { db, shop } = await courseContext();
      const session = await gatedSession(db, shop.id);
      const diver = await diverHoldingCard(db, shop.id, "pending", { status: "pending" });

      // The exact level the course demands, and still refused: nobody has
      // checked this card yet, and enrollment is where the shop finds out.
      await expect(enroll(db, shop.id, session.id, diver.id)).resolves.toEqual({
        ok: false,
        reason: "course_prerequisite",
      });
    });

    it("refuses a verified card staff have since archived", async () => {
      const { db, shop } = await courseContext();
      const session = await gatedSession(db, shop.id);
      // Removing a card is how staff retract evidence they no longer stand
      // behind — a wrong diver, a bad scan, a card the agency disowned. A
      // soft-deleted row is invisible on the diver's record, and it must be
      // invisible to the gate too, or the retraction did nothing.
      const diver = await diverHoldingCard(db, shop.id, "archived", { deletedAt: nowDate() });

      await expect(enroll(db, shop.id, session.id, diver.id)).resolves.toEqual({
        ok: false,
        reason: "course_prerequisite",
      });
    });

    it("admits a verified card at the required rung", async () => {
      const { db, shop } = await courseContext();
      const session = await gatedSession(db, shop.id);
      const diver = await diverHoldingCard(db, shop.id, "valid", {});

      await expect(enroll(db, shop.id, session.id, diver.id)).resolves.toMatchObject({ ok: true });
    });

    it("admits an imported ladder card that no staffer has confirmed yet (ADR 20260724-import-verified-cards)", async () => {
      const { db, shop } = await courseContext();
      const session = await gatedSession(db, shop.id);
      // A migrated card lands `verified` with `importedAt` set and
      // `reviewedAt` still null — "verified, awaiting a quick confirm". That
      // pending confirm is a nudge, not a gate: the product owner's decision
      // (H-20260724-contact-importer-trust-shop) is that what the prior system held was checked there, so the
      // level ladder clears on `verified` alone and the diver enrolls. The one
      // gate the confirm really holds is the enriched-air fill, not this.
      const diver = await diverHoldingCard(db, shop.id, "imported", {
        importedAt: nowDate(),
        reviewedAt: null,
        importedFromLabel: "Prior shop system",
      });

      await expect(enroll(db, shop.id, session.id, diver.id)).resolves.toMatchObject({ ok: true });
    });
  });

  it("schedules an entry-level course session with no cert gate, and an ordinary trip with one", async () => {
    const { db, shop } = ctx;
    // Open to uncertified divers — that is the point of the course, and the
    // session must not inherit the shop's default Open Water gate.
    const discover = await createCourse(db, {
      shopId: shop.id,
      title: "Try Scuba — evening",
      minimumCertificationLevel: null,
    });
    if (!discover) throw new Error("course not created");
    const session = await createTrip(db, {
      shopId: shop.id,
      courseId: discover.id,
      title: "Try Scuba — Thursday evening",
      startsAt: new Date("2030-08-01T22:00:00.000Z"),
      endsAt: new Date("2030-08-02T01:00:00.000Z"),
      capacity: 4,
    });
    if (!session) throw new Error("session not created");
    const [gate] = await db
      .select()
      .from(tripRequirements)
      .where(eq(tripRequirements.tripId, session.id));
    expect(gate?.minimumCertificationLevel).toBeNull();
    expect(gate?.requiresWaiver).toBe(true);

    const charter = await createTrip(db, {
      shopId: shop.id,
      title: "Two-tank reef charter",
      startsAt: new Date("2030-08-03T13:00:00.000Z"),
      endsAt: new Date("2030-08-03T17:00:00.000Z"),
      capacity: 8,
    });
    if (!charter) throw new Error("charter not created");
    const [charterGate] = await db
      .select()
      .from(tripRequirements)
      .where(eq(tripRequirements.tripId, charter.id));
    expect(charterGate?.minimumCertificationLevel).toBe("open_water");
  });
});
