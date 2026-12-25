import { and, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { paymentEntries } from "@/db/money/payments";
import {
  boats,
  bookingPaymentEvents,
  bookings,
  cards,
  courses,
  diveSites,
  executedDives,
  tripAssignments,
  tripDives,
  tripRequirements,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema";
import { withDemoCrewEvidence } from "@/db/seed/crew-evidence";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { rollCallCheckpoints } from "@/lib/boarding/roll-call";
import { DAY_MS } from "@/lib/time/clock";
import { seedArrivals } from "./arrivals";
import { type Cohort, firstFree, siteAndLens } from "./booth-days";
import { at } from "./clock";

/** The session two students finished, and the shop certified. */
export const SHOP_CERTIFIED_TITLE = "Rescue Diver — weekend course";

/** The hull the weekend course sails on: the small boat, for the inside reefs. */
const SHOP_CERTIFIED_HULL = "Mantis I";

/**
 * The course's four sessions in the water, two a day, all on the shallow
 * inside reefs a rescue course works from: the exercises at the surface and
 * the self-rescue on Saturday, the unresponsive diver brought up from the
 * bottom and the missing-diver search on Sunday. `day` counts from 0.
 *
 * A Rescue Diver course, not Advanced Open Water: AOW is five adventure dives,
 * one of them a Deep dive past 18 m. The demo cannot establish the actual
 * underwater groups and agency-specific conditions that would permit its
 * students to dive at a Deep-gated site, so it keeps the Rescue story until
 * those facts can be recorded (dive-domain review of the demo reseed).
 */
const SHOP_CERTIFIED_DIVES: readonly {
  title: string;
  site: string;
  day: number;
  enteredAfterMin: number;
  minutes: number;
  maxDepthMeters: number;
}[] = [
  {
    title: "Self-rescue and the tired diver",
    site: "Pickles Reef",
    day: 0,
    enteredAfterMin: 75,
    minutes: 40,
    maxDepthMeters: 6,
  },
  {
    title: "Panicked and responsive divers at the surface",
    site: "Pickles Reef",
    day: 0,
    enteredAfterMin: 190,
    minutes: 45,
    maxDepthMeters: 5,
  },
  {
    title: "Unresponsive diver brought up from the bottom",
    site: "Christ of the Abyss",
    day: 1,
    enteredAfterMin: 75,
    minutes: 45,
    maxDepthMeters: 7,
  },
  {
    title: "Missing-diver search and the final scenario",
    site: "Christ of the Abyss",
    day: 1,
    enteredAfterMin: 190,
    minutes: 50,
    maxDepthMeters: 8,
  },
];

/**
 * **Two cards the shop issued**: a weekend Rescue Diver course that
 * finished in the last fortnight, both students certified by the instructor
 * on the second afternoon, the way `issueShopCard` writes it, so
 * their recaps carry the card and Reports counts them as certified here.
 */
export async function seedShopCertified(
  db: DbExecutor,
  shopId: string,
  ctx: { cohort: Cohort; used: Set<string>; instructorId: string },
): Promise<void> {
  const [course] = await db
    .select()
    .from(courses)
    .where(and(eq(courses.shopId, shopId), eq(courses.title, "Rescue Diver")));
  if (!course) return;
  const [hull] = await db
    .select({ id: boats.id })
    .from(boats)
    .where(and(eq(boats.shopId, shopId), eq(boats.name, SHOP_CERTIFIED_HULL)));
  if (!hull) return;
  const back = await lastFreeWeekend(db, shopId, ctx.instructorId, hull.id);
  if (back === null) return;
  const saturday = { startsAt: at(-back, 8, 0), endsAt: at(-back, 16, 0) };
  const sunday = { startsAt: at(-back + 1, 8, 0), endsAt: at(-back + 1, 16, 0) };
  const days = [saturday, sunday];
  const window = { startsAt: saturday.startsAt, endsAt: sunday.endsAt };
  const session = await writeCertifiedSession(db, shopId, {
    course,
    hullId: hull.id,
    back,
    days,
    window,
    instructorId: ctx.instructorId,
  });
  const issuedAt = at(-back + 1, 15, 40);
  const seated = await seatCertifiedStudents(db, shopId, {
    ...ctx,
    course,
    trip: session.trip,
    window,
    issuedAt,
  });
  await countCertifiedSession(db, shopId, {
    ...session,
    window,
    seated,
    instructorId: ctx.instructorId,
  });
}

type Window = { startsAt: Date; endsAt: Date };
type Course = typeof courses.$inferSelect;
type Trip = typeof tripsWithDeleted.$inferSelect;

async function lastFreeWeekend(
  db: DbExecutor,
  shopId: string,
  instructorId: string,
  hullId: string,
): Promise<number | null> {
  // The latest weekend the instructor and the hull had free, at least a week back.
  for (let candidate = 9; candidate <= 40; candidate += 1) {
    const span = { startsAt: at(-candidate, 8, 0), endsAt: at(-candidate + 1, 16, 0) };
    const overlapping = and(
      eq(tripsWithDeleted.shopId, shopId),
      lt(tripsWithDeleted.startsAt, span.endsAt),
      gt(tripsWithDeleted.endsAt, span.startsAt),
    );
    const clashes = await db.$count(
      tripAssignments,
      and(
        eq(tripAssignments.personId, instructorId),
        inArray(
          tripAssignments.tripId,
          db
            .select({ id: tripsWithDeleted.id })
            .from(tripsWithDeleted)
            .where(and(overlapping, isNull(tripsWithDeleted.deletedAt))),
        ),
      ),
    );
    const hullOuts = await db.$count(
      tripsWithDeleted,
      and(eq(tripsWithDeleted.boatId, hullId), overlapping, isNull(tripsWithDeleted.deletedAt)),
    );
    if (clashes === 0 && hullOuts === 0) {
      return candidate;
    }
  }
  return null;
}

async function writeCertifiedSession(
  db: DbExecutor,
  shopId: string,
  ctx: {
    course: Course;
    hullId: string;
    back: number;
    days: readonly Window[];
    window: Window;
    instructorId: string;
  },
) {
  const { course, back, days, window } = ctx;
  const siteIds = new Map(
    (
      await db
        .select({ id: diveSites.id, name: diveSites.name })
        .from(diveSites)
        .where(eq(diveSites.shopId, shopId))
    ).map((row) => [row.name, row.id]),
  );
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId,
      courseId: course.id,
      title: SHOP_CERTIFIED_TITLE,
      description:
        "Surface rescues and self-rescue on Saturday; an unresponsive diver and a missing-diver search on Sunday.",
      ...window,
      capacity: 4,
      plannedDives: SHOP_CERTIFIED_DIVES.length,
      priceCents: null,
      boatId: ctx.hullId,
      lensId: (await siteAndLens(db, shopId, SHOP_CERTIFIED_DIVES[0]?.site ?? "", "Learning"))
        .lensId,
      createdAt: at(-back - 40, 10, 0),
    })
    .returning();
  if (!trip) throw new Error("seed: the certified course session was not written");
  await db
    .insert(tripScheduleDays)
    .values(days.map((day, index) => ({ tripId: trip.id, dayNumber: index + 1, ...day })));
  await db.insert(tripDives).values(
    SHOP_CERTIFIED_DIVES.map((dive, index) => ({
      tripId: trip.id,
      diveNumber: index + 1,
      title: dive.title,
      diveSiteId: siteIds.get(dive.site) ?? null,
    })),
  );
  // Every session in the log, with its depth.
  const logged = SHOP_CERTIFIED_DIVES.map((dive, index) => {
    const dayStarts = (days[dive.day] ?? days[0])?.startsAt ?? window.startsAt;
    const enteredAt = new Date(dayStarts.getTime() + dive.enteredAfterMin * 60_000);
    return {
      shopId,
      tripId: trip.id,
      diveNumber: index + 1,
      actualSiteId: siteIds.get(dive.site) ?? null,
      enteredAt,
      exitedAt: new Date(enteredAt.getTime() + dive.minutes * 60_000),
      maxDepthMeters: dive.maxDepthMeters,
      recordedByPersonId: ctx.instructorId,
    };
  });
  await db.insert(executedDives).values(logged);
  await db.insert(tripRequirements).values({
    tripId: trip.id,
    shopId,
    requiresWaiver: true,
    minimumCertificationLevel: course.minimumCertificationLevel ?? "open_water",
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: false,
  });
  await db.insert(tripAssignments).values({
    shopId,
    tripId: trip.id,
    personId: ctx.instructorId,
    tripRole: "instructor",
  });
  return { trip, logged };
}

async function seatCertifiedStudents(
  db: DbExecutor,
  shopId: string,
  ctx: {
    cohort: Cohort;
    used: Set<string>;
    instructorId: string;
    course: Course;
    trip: Trip;
    window: Window;
    issuedAt: Date;
  },
): Promise<string[]> {
  const { course, trip, window, issuedAt } = ctx;
  const seated: string[] = [];
  for (const lead of [16, 9]) {
    const student = await firstFree(db, {
      shopId,
      candidates: ctx.cohort,
      used: ctx.used,
      window,
      accept: (diver) => diver.level === "advanced_open_water",
    });
    if (!student) break;
    const bookedAt = new Date(window.startsAt.getTime() - lead * DAY_MS);
    const [booking] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId,
        tripId: trip.id,
        personId: student.id,
        status: "booked",
        createdAt: bookedAt,
      })
      .returning({ id: bookings.id });
    if (!booking) continue;
    seated.push(booking.id);
    // Seen at the desk the first morning.
    await seedArrivals(db, [
      {
        shopId,
        tripId: trip.id,
        bookingId: booking.id,
        recordedByPersonId: ctx.instructorId,
        occurredAt: new Date(window.startsAt.getTime() - 30 * 60_000),
      },
    ]);
    // Paid at the desk on the first morning, so the course's money falls in
    // the month it ran, where Reports' "By kind" counts it too.
    const paidAt = new Date(window.startsAt.getTime() - (lead + 20) * 60_000);
    await db.insert(bookingPaymentEvents).values(
      paymentEntries({
        shopId,
        bookingId: booking.id,
        status: "paid",
        amountCents: course.priceCents,
        currency: "usd",
        createdAt: paidAt,
        updatedAt: paidAt,
      }),
    );
    await db.insert(cards).values({
      kind: "level",
      shopId,
      personId: student.id,
      agency: course.agency === "ssi" ? "ssi" : "padi",
      level: "rescue",
      identifier: null,
      status: "verified",
      issuedByShopAt: issuedAt,
      issuedFromTripId: trip.id,
      issuedByPersonId: ctx.instructorId,
      reviewedAt: issuedAt,
      reviewedByPersonId: ctx.instructorId,
      createdAt: issuedAt,
    });
  }
  return seated;
}

async function countCertifiedSession(
  db: DbExecutor,
  shopId: string,
  ctx: {
    trip: Trip;
    logged: readonly { exitedAt: Date }[];
    window: Window;
    seated: readonly string[];
    instructorId: string;
  },
): Promise<void> {
  const { trip, logged, window, seated } = ctx;
  const counts = rollCallCheckpoints(trip.plannedDives).map((checkpoint, index) => ({
    checkpoint,
    meetingDay: index === 0 ? 0 : (SHOP_CERTIFIED_DIVES[index - 1]?.day ?? 0),
    occurredAt:
      index === 0
        ? new Date(window.startsAt.getTime() + 20 * 60_000)
        : new Date((logged[index - 1]?.exitedAt ?? window.startsAt).getTime() + 5 * 60_000),
  }));
  if (seated.length > 0) {
    await seedRollCallEvidence(
      db,
      seated.flatMap((bookingId, seat) =>
        counts.map(({ checkpoint, meetingDay, occurredAt }) => ({
          shopId,
          tripId: trip.id,
          bookingId,
          meetingDay,
          recordedByPersonId: ctx.instructorId,
          status: "boarded" as const,
          checkpoint,
          source: "live" as const,
          occurredAt: new Date(occurredAt.getTime() + seat * 1_000),
        })),
      ),
      { observesPrevious: false },
    );
  }
  await seedRollCallEvidence(
    db,
    await withDemoCrewEvidence(
      db,
      shopId,
      counts.map(({ checkpoint, meetingDay, occurredAt }) => ({
        shopId,
        tripId: trip.id,
        meetingDay,
        subjectKind: "crew" as const,
        crewPersonId: ctx.instructorId,
        recordedByPersonId: ctx.instructorId,
        status: "boarded" as const,
        checkpoint,
        source: "live" as const,
        occurredAt: new Date(occurredAt.getTime() + seated.length * 1_000),
      })),
    ),
    { observesPrevious: false },
  );
}
