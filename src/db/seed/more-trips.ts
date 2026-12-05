import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { listTripReadiness } from "@/db/boarding/readiness";
import type { DbExecutor } from "@/db/client";
import { paymentEntries } from "@/db/money/payments";
import {
  boats,
  bookingPaymentEvents,
  bookings,
  cards,
  type DiveSpecialty,
  deals,
  executedDives,
  interests,
  notificationDeliveries,
  people,
  personRoles,
  preDepartureCheckEvents,
  preDepartureChecklistItems,
  type TripAssignmentRole,
  tripAssignments,
  tripDives,
  tripRequirements,
  tripScheduleDays,
  trips,
  waiverRecords,
} from "@/db/schema";
import { withDemoCrewEvidence } from "@/db/seed/crew-evidence";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { seatHeld } from "@/db/trips/trips-queries";
import { rollCallCheckpoints } from "@/lib/boarding/roll-call";
import { seedArrivals } from "./arrivals";
import { seedDepartureBoatSafetySnapshot } from "./boat-safety-snapshot";
import { at, DEMO_DAWN_BOAT, nextCreatedAt } from "./clock";
import { paperRelease, signingNames } from "./paper-release";

/** The returned demo departure that gives Close-Out a finished local-day dive. */
export const DEMO_COMPLETED_TRIP_TITLE = "Dawn Two-Tank — Molasses Reef";

/** The roster's "Party of 2" line (issue #2677): a pair waiting on a full charter. */
async function seedWaitlistInterest(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  personId: string,
) {
  await db.insert(interests).values({
    shopId,
    scope: "departure",
    askedBy: "diver",
    tripId,
    personId,
    partySize: 2,
    askedAt: nextCreatedAt(),
  });
}

type ExtraTripDef = {
  title: string;
  description: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  plannedDives?: number;
  siteName?: string;
  /**
   * Where the *second* tank goes, when the title names two moorings. Without
   * it a two-site day would put both dives on the first site and the schedule
   * card would name one place for a trip whose own title names two.
   */
  secondSiteName?: string;
  courseTitle?: string;
  isNight?: boolean;
  isWreck?: boolean;
  status?: "scheduled" | "cancelled";
  conditionsHold?: boolean;
  conditionsSummary?: string;
  completedDemo?: boolean;
  roster: number[];
  priceCents?: number;
};

/**
 * A fuller month: charters and course sessions beyond the four headline
 * boats seeded above, so the schedule reads like a shop that runs most days
 * of the week — not four trips in a fortnight. Every catalog course gets at
 * least one dated session somewhere in here (several get two), the two new
 * dive sites (Duane, Pickles Reef) earn their keep, and a couple of trips
 * are cancelled outright — the weather does that to a real boat schedule.
 *
 * Drawn entirely from the extended roster (customers[10] and up) so nothing
 * here touches today's three exactly-asserted boats, and Hana (customers[12],
 * who must stay booked on *nothing*, see the comment at her cert rows above)
 * never appears. Most bookings get a signed waiver — the same "most people
 * fill it out" norm as today's reef trip — with a steady ~1-in-7 left
 * unsigned so a diver profile or a trip's Guests tab still shows the
 * occasional straggler.
 */
export async function seedMoreTrips(
  db: DbExecutor,
  shopId: string,
  ctx: {
    customers: { id: string }[];
    siteByName: Map<string, { id: string; name: string }>;
    courseRows: Array<{
      id: string;
      title: string;
      minimumCertificationLevel:
        | "open_water"
        | "advanced_open_water"
        | "rescue"
        | "divemaster"
        | "instructor"
        | null;
      priceCents?: number | null;
    }>;
    instructorId: string;
    captainId: string | undefined;
    divemasterId: string | undefined;
    waiverTemplate: {
      id: string;
      title: string;
      version: number;
      materialGeneration: number;
      body: string;
    };
  },
): Promise<void> {
  const { customers, siteByName, courseRows, instructorId, captainId, divemasterId } = ctx;
  const courseByTitle = new Map(courseRows.map((course) => [course.title, course]));

  // Everyone from the extended roster except: Hana (12, must stay unbooked),
  // and the five deliberately-uncertified walk-ups (27, 38, 58, 68, 78), who
  // only ever appear on an entry-level session below.
  const excludedFromPool = new Set([12, 27, 38, 58, 68, 78]);
  const generalPool = customers
    .map((_, index) => index)
    .filter((index) => index >= 10 && index < customers.length && !excludedFromPool.has(index));
  let poolCursor = 0;
  const draw = (n: number): number[] => {
    const picked: number[] = [];
    for (let i = 0; i < n; i++) {
      const index = generalPool[poolCursor % generalPool.length];
      if (index !== undefined) picked.push(index);
      poolCursor++;
    }
    return picked;
  };

  const reviewed = await reviewedCardHolders(db, shopId, customers);
  const drawBoarded = (n: number) => preferReviewedCards(draw(n), generalPool, reviewed);
  /** The demo shop's ordinary boat fare, for a charter its definition does not price. */
  const DEMO_TWO_TANK_PRICE_CENTS = 9500;

  // Each capacity/booked pair is chosen so its remaining-seat count never
  // reads "3 spots left" (the reef trip's exact, asserted text), "Full" (the
  // wreck charter's alone), or "6 spots left" (reserved for a spec's own
  // throwaway trip) — see the comment above `laterRosters`.
  const tripDefs: ExtraTripDef[] = [
    {
      title: DEMO_COMPLETED_TRIP_TITLE,
      description: "A first-light boat, back at the dock before the regular morning run.",
      // This is deliberately on the shop's local day, not yesterday in UTC: the
      // close-out should show a real completed departure while the demo clock is
      // at its stable 09:30 local baseline.
      startsAt: at(0, DEMO_DAWN_BOAT.sails.hour, DEMO_DAWN_BOAT.sails.minute),
      endsAt: at(0, DEMO_DAWN_BOAT.docks.hour, DEMO_DAWN_BOAT.docks.minute),
      capacity: 12,
      siteName: "Molasses Reef",
      completedDemo: true,
      roster: drawBoarded(8),
    },
    {
      title: "Morning Two-Tank — Molasses Reef",
      description: "An early boat on the outer reef, back at the dock before the wind picks up.",
      startsAt: at(1, 7, 0),
      endsAt: at(1, 10, 30),
      capacity: 12,
      siteName: "Molasses Reef",
      roster: draw(8),
    },
    {
      title: "Two-Tank Reef — French Reef",
      description: "Ledges and swim-throughs — a second boat the same week as the regulars.",
      startsAt: at(2, 11, 0),
      endsAt: at(2, 14, 30),
      capacity: 10,
      siteName: "French Reef",
      roster: draw(8),
    },
    {
      title: "Scuba Refresher — half day",
      description: "A patient skills tune-up before getting back in the water.",
      startsAt: at(4, 9, 0),
      endsAt: at(4, 13, 0),
      capacity: 4,
      courseTitle: "Scuba Refresher",
      // Both lapsed-card divers from the roster above — exactly who a
      // refresher course is for.
      roster: [31, 66],
    },
    {
      title: "Two-Tank Reef — Benwood & Molasses",
      description: "Shallow wreck first, coral heads second — a quiet midweek boat.",
      startsAt: at(6, 8, 0),
      endsAt: at(6, 11, 30),
      capacity: 12,
      siteName: "Benwood Wreck",
      secondSiteName: "Molasses Reef",
      roster: draw(5),
    },
    {
      title: "Sunset Two-Tank — French Reef",
      description: "Ledges and swim-throughs with the light coming in low on the second tank.",
      startsAt: at(8, 16, 0),
      endsAt: at(8, 19, 30),
      capacity: 10,
      siteName: "French Reef",
      roster: draw(9),
    },
    {
      title: "Rescue Diver — three-day course",
      description: "Problem prevention and rescue skills for experienced divers.",
      // Kept clear of the seeded Open Water course (day 9-11) and Deep Diver
      // (day 20-21) — both also crew Marcus, and overlapping his assignment
      // window would collide (see the "no seeded course may overlap" rule
      // near seedMoreTrips's top).
      startsAt: at(58, 8, 0),
      endsAt: at(60, 17, 0),
      capacity: 4,
      courseTitle: "Rescue Diver",
      roster: [29, 40, 42],
    },
    {
      title: "Sunset Two-Tank — Christ of the Abyss (weather hold)",
      description: "Canceled ahead of a small-craft advisory; rescheduling with everyone booked.",
      startsAt: at(10, 16, 0),
      endsAt: at(10, 19, 30),
      capacity: 10,
      siteName: "Christ of the Abyss",
      status: "cancelled",
      conditionsHold: true,
      conditionsSummary: "Small-craft advisory through the afternoon — the crew called it early.",
      roster: [],
    },
    {
      title: "Discover Scuba Diving — afternoon",
      description:
        "A small, instructor-led first breath underwater. No prior certification required.",
      startsAt: at(12, 13, 0),
      endsAt: at(12, 16, 0),
      plannedDives: 1,
      capacity: 4,
      courseTitle: "Discover Scuba Diving",
      roster: [27, ...draw(1)],
    },
    {
      title: "Wreck Trip — USCGC Duane",
      description: "A second deep advanced wreck. AOW + Deep + nitrox required.",
      startsAt: at(14, 12, 0),
      endsAt: at(14, 16, 0),
      capacity: 10,
      siteName: "USCGC Duane",
      isWreck: true,
      roster: [18, 19, 20, 21, 22, 23],
    },
    {
      title: "Two-Tank Reef — French Reef (small craft advisory)",
      description: "Canceled for weather; nobody had booked yet.",
      startsAt: at(17, 11, 0),
      endsAt: at(17, 14, 30),
      capacity: 10,
      siteName: "French Reef",
      status: "cancelled",
      conditionsHold: true,
      conditionsSummary: "Small-craft advisory — rescheduled for later in the month.",
      roster: [],
    },
    {
      title: "Two-Tank Reef — Pickles Reef",
      description:
        "The barrel-coral classic — beginner-friendly and one of the busiest boats this week.",
      startsAt: at(16, 11, 30),
      endsAt: at(16, 15, 0),
      capacity: 12,
      siteName: "Pickles Reef",
      roster: draw(11),
    },
    {
      title: "Family Two-Tank — Christ of the Abyss",
      description: "A gentle, shallow boat — a good first charter for a family diving together.",
      startsAt: at(19, 10, 0),
      endsAt: at(19, 13, 30),
      capacity: 8,
      siteName: "Christ of the Abyss",
      roster: draw(6),
    },
    {
      title: "Try Scuba — SSI first dive",
      description: "A supervised first scuba experience.",
      // Day 20 is the seeded Deep Diver session's own window (day 20-21) —
      // kept clear so both keep their own claim on Marcus's crew slot.
      startsAt: at(61, 13, 0),
      endsAt: at(61, 16, 0),
      capacity: 4,
      courseTitle: "Try Scuba",
      roster: draw(2),
    },
    {
      title: "Midweek Two-Tank — Molasses Reef",
      description: "A quiet boat on the outer reef — plenty of room this week.",
      startsAt: at(23, 12, 0),
      endsAt: at(23, 15, 30),
      capacity: 12,
      siteName: "Molasses Reef",
      roster: draw(4),
    },
    {
      title: "Three-Day SSI Certification — Open Water",
      description: "SSI's entry-level autonomous diver certification.",
      // Days 22 and 24 are reserved by e2e specs that create their own
      // Marcus-crewed session there (courses.spec.ts, gear-fit-and-age.spec.ts)
      // — kept clear so setTripCrew's overlap check never collides with them.
      startsAt: at(63, 9, 0),
      endsAt: at(65, 17, 0),
      capacity: 4,
      courseTitle: "SSI Open Water Diver",
      // The three previously-uncertified walk-ups — finally taking the class.
      roster: [58, 68, 78],
    },
    {
      title: "Night Dive — French Reef",
      description: "Torches, tarpon, and bioluminescence. Night specialty required.",
      startsAt: at(25, 19, 0),
      endsAt: at(25, 22, 30),
      capacity: 8,
      isNight: true,
      roster: [24, 25, 29],
    },
    {
      title: "Two-Tank Reef — Benwood Wreck",
      description: "Bow to stern along the sand, then back over the plates.",
      startsAt: at(26, 9, 0),
      endsAt: at(26, 12, 30),
      capacity: 10,
      siteName: "Benwood Wreck",
      roster: draw(8),
    },
    {
      title: "Advanced Adventurer — two-day course",
      description: "Five guided specialty adventure dives.",
      startsAt: at(26, 13, 0),
      endsAt: at(27, 17, 0),
      capacity: 5,
      courseTitle: "Advanced Adventurer",
      roster: [52, 55, 61],
    },
    {
      title: "Two-Site Combo — Statue & Molasses Reef",
      description: "Classic shallow sites, then the outer reef on the second tank.",
      startsAt: at(28, 11, 0),
      endsAt: at(28, 14, 30),
      capacity: 12,
      siteName: "Christ of the Abyss",
      secondSiteName: "Molasses Reef",
      roster: draw(7),
    },
    {
      title: "Two-Tank Reef — French Reef & Molasses",
      description: "Ledges first, the outer reef second — a two-site charter, dock to dock.",
      startsAt: at(30, 8, 0),
      endsAt: at(30, 11, 30),
      capacity: 12,
      siteName: "French Reef",
      secondSiteName: "Molasses Reef",
      roster: draw(8),
    },
    {
      title: "Advanced Wreck — USCGC Duane",
      description: "A second sailing to the Duane. AOW + Deep + nitrox required.",
      startsAt: at(33, 12, 0),
      endsAt: at(33, 16, 0),
      capacity: 10,
      siteName: "USCGC Duane",
      isWreck: true,
      roster: draw(6),
    },
    {
      title: "Peak Performance Buoyancy — weekend",
      description: "A real weight check, then two dives spent hovering.",
      startsAt: at(35, 9, 0),
      endsAt: at(35, 17, 0),
      capacity: 4,
      courseTitle: "Peak Performance Buoyancy",
      roster: draw(2),
    },
    {
      title: "Two-Tank Reef — Pickles & French",
      description: "A second sailing to the barrel-coral reef, paired with French Reef.",
      startsAt: at(36, 11, 30),
      endsAt: at(36, 15, 0),
      capacity: 12,
      siteName: "Pickles Reef",
      secondSiteName: "French Reef",
      roster: draw(10),
    },
    {
      title: "Diver Stress & Rescue — SSI two-day",
      description: "Recognize stress and respond to diver emergencies.",
      startsAt: at(39, 9, 0),
      endsAt: at(40, 17, 0),
      capacity: 4,
      courseTitle: "Diver Stress & Rescue",
      roster: [64, 70],
    },
    {
      title: "Wreck Diver — PADI four dives",
      description: "Survey, mapping, and limited penetration on four dives.",
      startsAt: at(41, 9, 0),
      endsAt: at(42, 17, 0),
      capacity: 4,
      courseTitle: "Wreck Diver",
      roster: [74, 80],
    },
    {
      title: "Nitrox 40 — SSI one day",
      description: "Use nitrox mixes up to 40 percent oxygen.",
      startsAt: at(44, 9, 0),
      endsAt: at(44, 17, 0),
      capacity: 5,
      courseTitle: "Nitrox 40",
      roster: draw(3),
    },
    {
      title: "Afternoon Two-Tank — Christ of the Abyss",
      description: "A late boat on the shallow statue site — good light for photos.",
      startsAt: at(46, 15, 0),
      endsAt: at(46, 18, 30),
      capacity: 10,
      siteName: "Christ of the Abyss",
      roster: draw(8),
    },
    {
      title: "Two-Tank Reef — Benwood & French",
      description: "The shallow wreck, then ledges and swim-throughs on the second tank.",
      startsAt: at(48, 8, 0),
      endsAt: at(48, 11, 30),
      capacity: 12,
      siteName: "Benwood Wreck",
      secondSiteName: "French Reef",
      roster: draw(10),
    },
    {
      title: "Night Dive — Benwood Wreck",
      description: "A shallower night charter — good for a diver's first dive after dark.",
      startsAt: at(50, 18, 30),
      endsAt: at(50, 22, 0),
      capacity: 8,
      isNight: true,
      roster: draw(4),
    },
    {
      title: "Sunrise Two-Tank — Molasses Reef",
      description: "First boat out, calm water, and the reef to yourselves for an hour.",
      startsAt: at(52, 7, 0),
      endsAt: at(52, 10, 30),
      capacity: 12,
      siteName: "Molasses Reef",
      roster: draw(10),
    },
    {
      title: "Divemaster — PADI internship kickoff",
      description: "The first professional rating, taught as an internship.",
      startsAt: at(54, 9, 0),
      endsAt: at(54, 13, 0),
      capacity: 2,
      courseTitle: "Divemaster",
      // Already Rescue-certified — the internship's actual entry gate.
      roster: [63],
    },
    {
      title: "Family Two-Tank — Molasses Reef",
      description: "A relaxed outer-reef boat, good for a family diving together.",
      startsAt: at(56, 10, 0),
      endsAt: at(56, 13, 30),
      capacity: 8,
      siteName: "Molasses Reef",
      roster: draw(6),
    },
  ];

  const insertedTrips = await db
    .insert(trips)
    .values(
      tripDefs.map((def) => ({
        shopId,
        courseId: def.courseTitle ? courseByTitle.get(def.courseTitle)?.id : undefined,
        title: def.title,
        description: def.description,
        startsAt: def.startsAt,
        endsAt: def.endsAt,
        capacity: def.capacity,
        plannedDives: def.plannedDives,
        status: def.status ?? "scheduled",
        conditionsHold: def.conditionsHold ?? false,
        conditionsSummary: def.conditionsSummary,
        // Every departure on the demo board carries a fare (UX audit
        // 2026-10-07, item 4): a run shop does not sell seats at no price, and
        // a board of amber "No price set" pills read as a half-built demo. A
        // course session takes its course's catalog price.
        priceCents:
          def.courseTitle && courseByTitle.get(def.courseTitle)?.priceCents != null
            ? null
            : (def.priceCents ?? DEMO_TWO_TANK_PRICE_CENTS),
      })),
    )
    .returning();

  await db.insert(tripScheduleDays).values(
    insertedTrips.flatMap((trip, index) => {
      const def = tripDefs[index];
      const dayCount = def?.courseTitle
        ? Math.round((trip.endsAt.getTime() - trip.startsAt.getTime()) / (24 * 60 * 60 * 1000)) + 1
        : 1;
      return Array.from({ length: dayCount }, (_, dayIndex) => ({
        tripId: trip.id,
        dayNumber: dayIndex + 1,
        startsAt:
          dayIndex === 0
            ? trip.startsAt
            : new Date(trip.startsAt.getTime() + dayIndex * 24 * 60 * 60 * 1000),
        endsAt:
          dayIndex === dayCount - 1
            ? trip.endsAt
            : new Date(
                trip.startsAt.getTime() + dayIndex * 24 * 60 * 60 * 1000 + 9 * 60 * 60 * 1000,
              ),
      }));
    }),
  );

  // One `trip_dives` row per planned dive, the way `trips.ts` and
  // `cert-gates.ts` already mint theirs.
  //
  // These thirty departures used to have none at all while every one of them
  // claimed `planned_dives = 2` (the column's default) — a shop whose schedule
  // says "two-tank" over a trip with zero dives on file. Nothing looked broken,
  // because "where does this trip go" used to fall back to a site on the trip
  // row, which could not say a two-site day named two, nor how many tanks were
  // still to be decided.
  //
  // Dive one carries the trip's site; dive two carries the second site when the
  // title names two moorings, and otherwise the same one — a two-tank day at a
  // single reef genuinely dives it twice, and `summarizeTripDiveSites`
  // de-duplicates, so the card still reads "Dive site · Molasses Reef". Course
  // sessions and the night charters carry no site at all, so their dives carry
  // none either: the honest state, and the one the "Site to be confirmed" line
  // was written for.
  await db.insert(tripDives).values(
    insertedTrips.flatMap((trip, index) => {
      const def = tripDefs[index];
      const firstSiteId = def?.siteName ? (siteByName.get(def.siteName)?.id ?? null) : null;
      const secondSiteId = def?.secondSiteName
        ? (siteByName.get(def.secondSiteName)?.id ?? null)
        : firstSiteId;
      return Array.from({ length: trip.plannedDives }, (_, dive) => ({
        tripId: trip.id,
        diveNumber: dive + 1,
        diveSiteId: dive === 0 ? firstSiteId : secondSiteId,
      }));
    }),
  );

  await db.insert(tripRequirements).values(
    insertedTrips.map((trip, i) => {
      const def = tripDefs[i];
      return {
        tripId: trip.id,
        shopId,
        requiresWaiver: true,
        // Course sessions gate on their own catalog minimum (Discover Scuba,
        // SSI Open Water, and Try Scuba all admit an uncertified diver — the
        // same rule createTrip applies); every other trip takes the shop's
        // default Open Water gate. The Duane wreck's AOW + Deep comes from
        // the site row itself and merges in at read time (readiness.ts).
        minimumCertificationLevel: def.courseTitle
          ? (courseByTitle.get(def.courseTitle)?.minimumCertificationLevel ?? null)
          : ("open_water" as const),
        requiredSpecialties: (def.isNight ? ["night"] : []) as DiveSpecialty[],
        requiresNitrox: def.isWreck ?? false,
        requiresPayment: def.isWreck ?? false,
      };
    }),
  );

  // Same deliberate variety as the demo shop above (see the long note there):
  // the first charter's crew carry **no** per-trip role, which is the state
  // every row written before the column existed is in, and the one no seeded
  // row exercised at all. Never the completed dawn boat: its stage taps are
  // recorded by its captain, and a boat with no captain role read "Home · a
  // deckhand" (issue #2503).
  type ScenarioCrewRow = { tripId: string; personId: string; tripRole: TripAssignmentRole | null };
  // The second supervisor in the water, as on the charters in `trips.ts`:
  // eight divers to one divemaster is under the shop's default 6:1 target, and
  // every boat read "Under target" (UX audit 2026-10-07, item 4).
  const [assistant] = await db
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(and(eq(people.shopId, shopId), eq(personRoles.role, "assistant_instructor")))
    .limit(1);
  let scenarioCharterIndex = 0;
  await db.insert(tripAssignments).values(
    insertedTrips.flatMap((trip, i): ScenarioCrewRow[] => {
      const def = tripDefs[i];
      if (def.courseTitle) {
        return [
          { tripId: trip.id, personId: instructorId, tripRole: "instructor" as TripAssignmentRole },
          ...(captainId
            ? [{ tripId: trip.id, personId: captainId, tripRole: "captain" as TripAssignmentRole }]
            : []),
        ];
      }
      const unspecified = !def.completedDemo && scenarioCharterIndex++ === 0;
      return [
        ...(captainId
          ? [
              {
                tripId: trip.id,
                personId: captainId,
                tripRole: unspecified ? null : ("captain" as TripAssignmentRole),
              },
            ]
          : []),
        ...(divemasterId
          ? [
              {
                tripId: trip.id,
                personId: divemasterId,
                tripRole: unspecified ? null : ("divemaster" as TripAssignmentRole),
              },
            ]
          : []),
        ...(assistant
          ? [
              {
                tripId: trip.id,
                personId: assistant.id,
                tripRole: unspecified ? null : ("divemaster" as TripAssignmentRole),
              },
            ]
          : []),
      ];
    }),
  );

  const insertedBookings = await db
    .insert(bookings)
    .values(
      insertedTrips.flatMap((trip, i) =>
        tripDefs[i].roster
          .map((index) => customers[index])
          .filter((person): person is { id: string } => person !== undefined)
          .map((person) => ({
            shopId,
            bookedAs: "diver" as const,
            tripId: trip.id,
            personId: person.id,
            status: "booked" as const,
            createdAt: nextCreatedAt(),
          })),
      ),
    )
    .returning();

  const completedTrip = insertedTrips.find((trip) => trip.title === DEMO_COMPLETED_TRIP_TITLE);
  const completedBookingIds = new Set(
    insertedBookings
      .filter((booking) => booking.tripId === completedTrip?.id)
      .map((booking) => booking.id),
  );
  if (completedTrip) {
    const completedBookings = insertedBookings.filter(
      (booking) => booking.tripId === completedTrip.id,
    );
    await seedDawnBoatRecord(db, shopId, completedTrip, captainId ?? instructorId);

    // A partially completed report run is more useful demo state than an empty
    // queue: six reports have gone out and two remain for the staffer to notice.
    // The existing delivery tables are the source of truth for this task; no
    // close-out-specific status row is invented here.
    const sentReportBookings = completedBookings.slice(
      0,
      Math.max(0, completedBookings.length - 2),
    );
    const recapDeliveries = sentReportBookings.map((booking, index) => ({
      shopId,
      bookingId: booking.id,
      kind: "trip_recap" as const,
      status: "sent" as const,
      providerMessageId: `demo-recap-${shopId}-${index}`,
      attemptedAt: new Date(at(0, 9, 15).getTime() + index * 1000),
    }));
    if (recapDeliveries.length > 0) {
      await db.insert(notificationDeliveries).values(recapDeliveries);
    }
  }

  // Most divers fill out their waiver before the boat leaves — roughly 6 in
  // 7 here, the same "most people sign" norm as today's reef trip — leaving
  // a steady trickle of stragglers so a Guests tab or a diver's profile still
  // shows the occasional unsigned card.
  const signedName = await signingNames(db, shopId);
  const extraWaiverRows = insertedBookings.map((booking, index) => {
    const createdAt = nextCreatedAt();
    // Boarded bookings are signed; the unsigned examples stay on future trips.
    const signed = completedBookingIds.has(booking.id) || (index + 1) % 7 !== 0;
    return {
      shopId,
      bookingId: booking.id,
      personId: booking.personId,
      templateId: ctx.waiverTemplate.id,
      templateTitle: ctx.waiverTemplate.title,
      templateVersion: ctx.waiverTemplate.version,
      templateGeneration: ctx.waiverTemplate.materialGeneration,
      templateBody: ctx.waiverTemplate.body,
      createdAt,
      ...(signed ? paperRelease(createdAt, instructorId, signedName(booking.personId)) : {}),
    };
  });
  if (extraWaiverRows.length > 0) await db.insert(waiverRecords).values(extraWaiverRows);

  if (completedTrip) {
    await seedCompletedRollCall(db, shopId, completedTrip, captainId ?? instructorId);
  }

  // The Duane wreck readiness track: three of the six divers paid or on
  // deposit — the other three (blocked by cert/specialty/nitrox regardless,
  // see the extended-roster certs above) still owe nothing on file.
  const duaneTrip = insertedTrips.find((trip) => trip.title === "Wreck Trip — USCGC Duane");
  if (duaneTrip) {
    const duaneBookings = insertedBookings.filter((b) => b.tripId === duaneTrip.id);
    const findDuaneBooking = (index: number) =>
      duaneBookings.find((b) => b.personId === customers[index]?.id);
    const duanePaymentPlan: Array<{
      booking: { id: string } | undefined;
      status: "paid" | "deposit_paid";
      amountCents: number;
    }> = [
      { booking: findDuaneBooking(18), status: "paid", amountCents: 18_000 },
      { booking: findDuaneBooking(19), status: "deposit_paid", amountCents: 6_000 },
      { booking: findDuaneBooking(20), status: "paid", amountCents: 18_000 },
    ];
    const duanePaymentSeed = duanePaymentPlan
      .filter((row) => row.booking !== undefined)
      .map((row) => ({
        shopId,
        bookingId: (row.booking as { id: string }).id,
        status: row.status,
        amountCents: row.amountCents,
        currency: "usd",
      }));
    if (duanePaymentSeed.length > 0)
      await db.insert(bookingPaymentEvents).values(paymentEntries(duanePaymentSeed));
  }

  // Front-desk texture: a wait-list interest on Pickles Reef, a promo midweek.
  const picklesTrip = insertedTrips.find((trip) => trip.title === "Two-Tank Reef — Pickles Reef");
  const quietTrip = insertedTrips.find((trip) => trip.title === "Midweek Two-Tank — Molasses Reef");
  const waitlistCandidate = customers[draw(1)[0] ?? -1];
  if (picklesTrip && waitlistCandidate) {
    await seedWaitlistInterest(db, shopId, picklesTrip.id, waitlistCandidate.id);
  }
  if (quietTrip) {
    await db
      .insert(deals)
      .values({
        shopId,
        tripId: quietTrip.id,
        status: "active",
        discountPercent: 20,
        code: "DEMO-MIDWEEK-20",
        stripeCouponId: "coupon_demo_midweek",
        stripePromotionCodeId: "promo_demo_midweek",
        expiresAt: at(22, 18),
        recipientCount: 6,
        createdByPersonId: null,
        createdAt: nextCreatedAt(),
      })
      .onConflictDoNothing();
  }
}

/**
 * **Nobody sails on the finished dawn boat with a card nobody has checked**
 * (UX review 2026-10-13, item 40). Its departure log is the record a shop
 * hands an insurer, and a plain `draw(8)` put Mateo Duarte aboard with his
 * card still "Pending review — not certified". The customers holding a
 * verified, reviewed card, by their index in `customers`.
 */
async function reviewedCardHolders(
  db: DbExecutor,
  shopId: string,
  customers: readonly { id: string }[],
): Promise<(index: number) => boolean> {
  const holders = new Set(
    (
      await db
        .select({ personId: cards.personId })
        .from(cards)
        .where(
          and(
            eq(cards.shopId, shopId),
            eq(cards.kind, "level"),
            eq(cards.status, "verified"),
            isNotNull(cards.reviewedAt),
          ),
        )
    ).map((row) => row.personId),
  );
  return (index) => holders.has(customers[index]?.id ?? "");
}

/**
 * A drawn diver without a reviewed card trades places with one from the far
 * end of the pool who has one. The caller's cursor has already moved exactly
 * as `draw` moved it, so no later boat's roster shifts.
 */
function preferReviewedCards(
  drawn: readonly number[],
  pool: readonly number[],
  hasReviewedCard: (index: number) => boolean,
): number[] {
  const spares = [...pool]
    .reverse()
    .filter((index) => !drawn.includes(index) && hasReviewedCard(index));
  return drawn.map((index) => (hasReviewedCard(index) ? index : (spares.shift() ?? index)));
}

/**
 * Minutes after sailing that the dawn boat's n-th count was called: at the
 * dock, then a few minutes after each dive's last diver was back aboard. Sail
 * 5:30, dive 1 in 5:50 and out 6:30, count 6:35; dive 2 in 7:10 and out 7:50,
 * count 7:55; the ride home docks at 8:30 (`DEMO_DAWN_BOAT`). The last count
 * comes before the dock, never on it (domain review of layer 2, finding 2).
 */
const DAWN_CHECKPOINT_MINUTES = [0, 65, 145] as const;

/** A dive's minutes in the water, and how long before its count the last diver surfaced. */
const DAWN_DIVE_MINUTES = 40;
const DAWN_EXIT_BEFORE_COUNT_MINUTES = 5;

/** When the dawn boat's n-th roll-call checkpoint was called. */
function dawnCheckpointAt(trip: { startsAt: Date }, index: number): Date {
  const minutes = DAWN_CHECKPOINT_MINUTES[index] ?? 145 + (index - 2) * 80;
  return new Date(trip.startsAt.getTime() + minutes * 60 * 1000);
}

/**
 * **The rest of the finished dawn boat's record** (UX review 2026-10-13, item
 * 40). Its departure log is headed "Ready to print if authorities or insurers
 * ever ask", and it printed the pre-departure check as five "Not checked",
 * every crew checkpoint as "Awaiting roll call" and "No post-dive record has
 * been saved", under a Today card reading "All home · last roll call closed by
 * Sal Moretti". A crew that ran the day would have left all three, so the seed
 * writes what they would have: the checklist ticked at the dock before the
 * boat left, every crew member counted at each checkpoint, and both dives
 * logged. The divers' counts, at the same checkpoints, are
 * `seedCompletedRollCall`'s, written once their releases are on file.
 */
async function seedDawnBoatRecord(
  db: DbExecutor,
  shopId: string,
  trip: typeof trips.$inferSelect,
  recorderId: string,
): Promise<void> {
  const checkpoints = rollCallCheckpoints(trip.plannedDives);
  const minute = 60 * 1000;
  await seedDawnArrivals(db, shopId, trip, recorderId);

  // **It sailed on a hull** (fourth review, item 11): with none, its
  // emergency card fell back to the shop line and its packet named no boat.
  // Mantis II, which nothing else takes out before the day's boats.
  const [dawnHull] = await db
    .select({ id: boats.id })
    .from(boats)
    .where(and(eq(boats.shopId, shopId), eq(boats.name, "Mantis II")))
    .limit(1);
  if (dawnHull) {
    await db.update(trips).set({ boatId: dawnHull.id }).where(eq(trips.id, trip.id));
    // The papers it sailed with, kept at the checkpoint (issue #3650).
    await seedDepartureBoatSafetySnapshot(db, shopId, { ...trip, boatId: dawnHull.id });
  }

  // The safety check, a quarter of an hour before the lines came off.
  const items = await db
    .select({ id: preDepartureChecklistItems.id })
    .from(preDepartureChecklistItems)
    .where(
      and(
        eq(preDepartureChecklistItems.shopId, shopId),
        isNull(preDepartureChecklistItems.deletedAt),
      ),
    )
    .orderBy(preDepartureChecklistItems.sortOrder);
  if (items.length > 0) {
    await db.insert(preDepartureCheckEvents).values(
      items.map((item, index) => ({
        shopId,
        tripId: trip.id,
        checklistItemId: item.id,
        recordedByPersonId: recorderId,
        status: "checked" as const,
        occurredAt: new Date(trip.startsAt.getTime() - (15 - index) * minute),
      })),
    );
  }

  // The crew half of the head count, at the same checkpoints as the divers.
  const crew = await db
    .select({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, trip.id));
  const crewRows = crew.flatMap(({ personId }) =>
    checkpoints.map((checkpoint, index) => ({
      shopId,
      tripId: trip.id,
      subjectKind: "crew" as const,
      crewPersonId: personId,
      recordedByPersonId: recorderId,
      status: "boarded" as const,
      checkpoint,
      source: "live" as const,
      occurredAt: dawnCheckpointAt(trip, index),
    })),
  );
  if (crewRows.length > 0)
    await seedRollCallEvidence(db, await withDemoCrewEvidence(db, shopId, crewRows), {
      observesPrevious: false,
    });

  // Both tanks logged at the reef's ordinary depth, each dive ending a few
  // minutes before the after-dive count that closes it.
  const plan = await db
    .select({ diveNumber: tripDives.diveNumber, diveSiteId: tripDives.diveSiteId })
    .from(tripDives)
    .where(eq(tripDives.tripId, trip.id))
    .orderBy(tripDives.diveNumber);
  const firstPlannedSiteId = plan.find((dive) => dive.diveSiteId)?.diveSiteId ?? null;
  if (plan.length > 0) {
    await db.insert(executedDives).values(
      plan.map((dive) => {
        const afterDive = dawnCheckpointAt(trip, dive.diveNumber).getTime();
        return {
          shopId,
          tripId: trip.id,
          diveNumber: dive.diveNumber,
          actualSiteId: dive.diveSiteId ?? firstPlannedSiteId,
          enteredAt: new Date(
            afterDive - (DAWN_DIVE_MINUTES + DAWN_EXIT_BEFORE_COUNT_MINUTES) * minute,
          ),
          exitedAt: new Date(afterDive - DAWN_EXIT_BEFORE_COUNT_MINUTES * minute),
          maxDepthMeters: dive.diveNumber === 1 ? 14 : 10,
          recordedByPersonId: recorderId,
        };
      }),
    );
  }
}

/**
 * The completed dawn boat's roll call, written once its releases are on file
 * so readiness reads the state it sailed in. Direct inserts skip
 * `recordRollCall`, so this applies its gate itself (#2415): a diver the gate
 * would refuse (no card, a card nobody verified) was turned away at the dock,
 * one explicit `not_boarded` and nothing after it, never "boarded".
 */
async function seedCompletedRollCall(
  db: DbExecutor,
  shopId: string,
  completedTrip: { id: string; startsAt: Date; plannedDives: number },
  rollCallRecorderId: string,
): Promise<void> {
  const readiness = await listTripReadiness(db, shopId, completedTrip.id);
  const mark = (
    bookingId: string,
    status: "boarded" | "not_boarded",
    checkpoint: string,
    index: number,
  ) => ({
    shopId,
    tripId: completedTrip.id,
    bookingId,
    recordedByPersonId: rollCallRecorderId,
    status,
    checkpoint,
    source: "live" as const,
    occurredAt: dawnCheckpointAt(completedTrip, index),
  });
  const rows = readiness.flatMap(({ booking, readiness: result }) =>
    result.status === "ready"
      ? rollCallCheckpoints(completedTrip.plannedDives).map((checkpoint, index) =>
          mark(booking.id, "boarded", checkpoint, index),
        )
      : [mark(booking.id, "not_boarded", "departure", 0)],
  );
  if (rows.length > 0) await seedRollCallEvidence(db, rows, { observesPrevious: false });
}

/** The dawn boat's divers all came through the desk: the arrival trail (#2702). */
async function seedDawnArrivals(
  db: DbExecutor,
  shopId: string,
  trip: { id: string; startsAt: Date },
  recordedByPersonId: string,
): Promise<void> {
  const seats = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, trip.id), seatHeld));
  await seedArrivals(
    db,
    seats.map((seat) => ({
      shopId,
      tripId: trip.id,
      bookingId: seat.id,
      recordedByPersonId,
      occurredAt: new Date(trip.startsAt.getTime() - 30 * 60_000),
    })),
  );
}
