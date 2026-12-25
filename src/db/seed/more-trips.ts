import { and, eq, isNotNull } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { paymentEntries } from "@/db/money/payments";
import {
  bookingPaymentEvents,
  bookings,
  cards,
  deals,
  includingRemoved,
  interests,
  notificationDeliveries,
  peopleWithRemoved,
  personRoles,
  type TripAssignmentRole,
  tripDives,
  tripRequirements,
  tripScheduleDays,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { mustExist } from "@/lib/platform/must-exist";
import { at, nextCreatedAt } from "./clock";
import { shopCrew } from "./crew-rows";
import { seedCompletedRollCall, seedDawnBoatRecord } from "./dawn-boat";
import { DEMO_COMPLETED_TRIP_TITLE, type ExtraTripDef, extraTripDefs } from "./more-trip-defs";
import { paperRelease, signingNames } from "./paper-release";

/** The roster's "Party of 2" line: a pair waiting on a full charter. */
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

async function seedTripScheduleDays(
  db: DbExecutor,
  insertedTrips: readonly (typeof tripsWithDeleted.$inferSelect)[],
  tripDefs: readonly ExtraTripDef[],
) {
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
}

async function seedExtraTripDives(
  db: DbExecutor,
  insertedTrips: readonly (typeof tripsWithDeleted.$inferSelect)[],
  tripDefs: readonly ExtraTripDef[],
  siteByName: Map<string, { id: string; name: string }>,
) {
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
}

type MoreTripsContext = {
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
};

type Trip = typeof tripsWithDeleted.$inferSelect;
type Seat = typeof bookings.$inferSelect;
type CourseByTitle = ReadonlyMap<string, MoreTripsContext["courseRows"][number]>;
type TripWithDef = { trip: Trip; def: ExtraTripDef };

function rosterDraw(customers: MoreTripsContext["customers"]) {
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
  return { generalPool, draw };
}

/** The demo shop's ordinary boat fare, for a charter its definition does not price. */
const DEMO_TWO_TANK_PRICE_CENTS = 9500;

async function insertExtraTrips(
  db: DbExecutor,
  shopId: string,
  tripDefs: readonly ExtraTripDef[],
  courseByTitle: CourseByTitle,
): Promise<Trip[]> {
  return db
    .insert(tripsWithDeleted)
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
        ...(def.cancelledAt ? { status: "cancelled" as const, cancelledAt: def.cancelledAt } : {}),
        conditionsHold: def.conditionsHold ?? false,
        conditionsSummary: def.conditionsSummary,
        // Every departure on the demo board carries a fare: a board of amber
        // "No price set" pills read as a half-built demo. A course session
        // takes its course's catalog price.
        priceCents:
          def.courseTitle && courseByTitle.get(def.courseTitle)?.priceCents != null
            ? null
            : (def.priceCents ?? DEMO_TWO_TANK_PRICE_CENTS),
      })),
    )
    .returning();
}

async function gateExtraTrips(
  db: DbExecutor,
  shopId: string,
  tripsWithDefs: readonly TripWithDef[],
  courseByTitle: CourseByTitle,
): Promise<void> {
  await db.insert(tripRequirements).values(
    tripsWithDefs.map(({ trip, def }) => {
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
        requiredSpecialties: def.isNight ? ["night" as const] : [],
        requiresNitrox: def.isWreck ?? false,
        requiresPayment: def.isWreck ?? false,
      };
    }),
  );
}

async function crewExtraTrips(
  db: DbExecutor,
  shopId: string,
  tripsWithDefs: readonly TripWithDef[],
  { instructorId, captainId, divemasterId }: MoreTripsContext,
): Promise<void> {
  // Same deliberate variety as the demo shop above (see the long note there):
  // the first charter's crew carry **no** per-trip role, which is the state
  // every row written before the column existed is in, and the one no seeded
  // row exercised at all. Never the completed dawn boat: its stage taps are
  // recorded by its captain, and a boat with no captain role read "Home · a
  // deckhand".
  type ScenarioCrewRow = { tripId: string; personId: string; tripRole: TripAssignmentRole | null };
  // The second supervisor in the water, as on the charters in `trips.ts`:
  // eight divers to one divemaster is under the shop's default 6:1 target, and
  // every boat read "Under target".
  const [assistant] = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(personRoles.role, "assistant_instructor")))
    .orderBy(peopleWithRemoved.fullName, peopleWithRemoved.id)
    .limit(1);
  let scenarioCharterIndex = 0;
  await shopCrew(db, shopId).values(
    tripsWithDefs.flatMap(({ trip, def }): ScenarioCrewRow[] => {
      if (def.courseTitle) {
        return [
          { tripId: trip.id, personId: instructorId, tripRole: "instructor" as const },
          ...(captainId
            ? [{ tripId: trip.id, personId: captainId, tripRole: "captain" as const }]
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
                tripRole: unspecified ? null : ("captain" as const),
              },
            ]
          : []),
        ...(divemasterId
          ? [
              {
                tripId: trip.id,
                personId: divemasterId,
                tripRole: unspecified ? null : ("divemaster" as const),
              },
            ]
          : []),
        ...(assistant
          ? [
              {
                tripId: trip.id,
                personId: assistant.id,
                tripRole: unspecified ? null : ("divemaster" as const),
              },
            ]
          : []),
      ];
    }),
  );
}

async function sendMostRecaps(
  db: DbExecutor,
  shopId: string,
  completedBookings: readonly Seat[],
): Promise<void> {
  // A partially completed report run is more useful demo state than an empty
  // queue: six reports have gone out and two remain for the staffer to notice.
  // The existing delivery tables are the source of truth for this task; no
  // close-out-specific status row is invented here.
  const sentReportBookings = completedBookings.slice(0, Math.max(0, completedBookings.length - 2));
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
async function signMostReleases(
  db: DbExecutor,
  shopId: string,
  { waiverTemplate, instructorId }: MoreTripsContext,
  insertedBookings: readonly Seat[],
  completedBookingIds: ReadonlySet<string>,
): Promise<void> {
  const signedName = await signingNames(db, shopId);
  const extraWaiverRows = insertedBookings.map((booking, index) => {
    const createdAt = nextCreatedAt();
    // Boarded bookings are signed; the unsigned examples stay on future trips.
    const signed = completedBookingIds.has(booking.id) || (index + 1) % 7 !== 0;
    return {
      shopId,
      bookingId: booking.id,
      personId: booking.personId,
      templateId: waiverTemplate.id,
      templateTitle: waiverTemplate.title,
      templateVersion: waiverTemplate.version,
      templateGeneration: waiverTemplate.materialGeneration,
      templateBody: waiverTemplate.body,
      createdAt,
      ...(signed ? paperRelease(createdAt, instructorId, signedName(booking.personId)) : {}),
    };
  });
  if (extraWaiverRows.length > 0) await db.insert(waiverRecords).values(extraWaiverRows);
}

// The Duane wreck readiness track: three of the six divers paid or on
// deposit — the other three (blocked by cert/specialty/nitrox regardless,
// see the extended-roster certs above) still owe nothing on file.
async function payForTheDuane(
  db: DbExecutor,
  shopId: string,
  customers: MoreTripsContext["customers"],
  insertedTrips: readonly Trip[],
  insertedBookings: readonly Seat[],
): Promise<void> {
  const duaneTrip = insertedTrips.find((trip) => trip.title === "Wreck Trip — USCGC Duane");
  if (!duaneTrip) return;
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
  const duanePaymentSeed = duanePaymentPlan.flatMap(({ booking, status, amountCents }) =>
    booking
      ? [{ shopId, bookingId: booking.id, status, amountCents, currency: "usd" as const }]
      : [],
  );
  if (duanePaymentSeed.length > 0)
    await db.insert(bookingPaymentEvents).values(paymentEntries(duanePaymentSeed));
}

async function seedMidweekDeal(db: DbExecutor, shopId: string, tripId: string): Promise<void> {
  await db
    .insert(deals)
    .values({
      shopId,
      tripId,
      status: "active",
      discountPercent: 20,
      code: "DEMO-MIDWEEK-20",
      stripeCouponId: "coupon_demo_midweek",
      stripePromotionCodeId: "promo_demo_midweek",
      expiresAt: at(22, 18),
      maxRedemptions: 6,
      recipientCount: 6,
      createdAt: nextCreatedAt(),
    })
    .onConflictDoNothing();
}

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
  ctx: MoreTripsContext,
): Promise<void> {
  const { customers, siteByName, courseRows, instructorId, captainId } = ctx;
  const courseByTitle = new Map(courseRows.map((course) => [course.title, course]));

  const { generalPool, draw } = rosterDraw(customers);
  const reviewed = await reviewedCardHolders(db, shopId, customers);
  const drawBoarded = (n: number) => preferReviewedCards(draw(n), generalPool, reviewed);
  // Each capacity/booked pair is chosen so its remaining-seat count never
  // reads "3 spots left" (the reef trip's exact, asserted text), "Full" (the
  // wreck charter's alone), or "6 spots left" (reserved for a spec's own
  // throwaway trip) — see the comment above `LATER_ROSTERS`.
  const tripDefs = extraTripDefs(draw, drawBoarded);

  const insertedTrips = await insertExtraTrips(db, shopId, tripDefs, courseByTitle);

  await seedTripScheduleDays(db, insertedTrips, tripDefs);

  await seedExtraTripDives(db, insertedTrips, tripDefs, siteByName);

  const tripsWithDefs = insertedTrips.map((trip, i) => ({
    trip,
    def: mustExist(tripDefs[i], `the definition of ${trip.title}`),
  }));
  await gateExtraTrips(db, shopId, tripsWithDefs, courseByTitle);
  await crewExtraTrips(db, shopId, tripsWithDefs, ctx);

  const insertedBookings = await db
    .insert(bookings)
    .values(
      tripsWithDefs.flatMap(({ trip, def }) =>
        def.roster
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

    await sendMostRecaps(db, shopId, completedBookings);
  }

  await signMostReleases(db, shopId, ctx, insertedBookings, completedBookingIds);

  if (completedTrip) {
    await seedCompletedRollCall(db, shopId, completedTrip, captainId ?? instructorId);
  }

  await payForTheDuane(db, shopId, customers, insertedTrips, insertedBookings);

  // Front-desk texture: a wait-list interest on Pickles Reef, a promo midweek.
  const picklesTrip = insertedTrips.find((trip) => trip.title === "Two-Tank Reef — Pickles Reef");
  const quietTrip = insertedTrips.find((trip) => trip.title === "Midweek Two-Tank — Molasses Reef");
  const waitlistCandidate = customers[draw(1)[0] ?? -1];
  if (picklesTrip && waitlistCandidate) {
    await seedWaitlistInterest(db, shopId, picklesTrip.id, waitlistCandidate.id);
  }
  if (quietTrip) await seedMidweekDeal(db, shopId, quietTrip.id);
}

/**
 * **Nobody sails on the finished dawn boat with a card nobody has checked**.
 * Its departure log is the record a shop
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
