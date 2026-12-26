import { and, eq, inArray, ne } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { DEMO_SHOP_SLUG } from "@/db/demo/demo-shop";
import {
  boats,
  crewAvailabilityBlocks,
  includingRemoved,
  people,
  peopleWithRemoved,
  personRoles,
  shops,
} from "@/db/schema";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { seedBoatAtSea } from "./boat-at-sea";
import { seedBookingCollections } from "./booking-collections";
import { seedBookings } from "./bookings";
import { fillWeeklyRun, seedBoothStories } from "./booth";
import { seedBuddyPairs } from "./buddy-teams";
import { LEAD_INSTRUCTOR_NAME, OWNER_NAME, RELIEF_INSTRUCTOR_NAME } from "./cast";
import { seedCatalog } from "./catalog";
import { seedCertGates } from "./cert-gates";
import { DEMO_SHOP_TIMEZONE, demoTodayDepartureStart } from "./clock";
import { seedCollectionHistory } from "./collection-history";
import { seedConservation } from "./conservation";
import { seedCounterBlockers } from "./counter-blockers";
import { seedCounterReceipts } from "./counter-receipts";
import { seedCounterRental } from "./counter-rental";
import { seedCourseFormWording } from "./course-form-wording";
import { seedCourseInquiries } from "./course-inquiries";
import { seedCourseMaterials } from "./course-materials";
import { seedCoursePhotos } from "./course-photos";
import { seedDateRequests } from "./date-requests";
import { seedDawnPayments } from "./dawn-payments";
import { seedDeskFollowThrough } from "./desk-follow-through";
import { seedDeskHandoff } from "./desk-handoff";
import { seedDeskTrail } from "./desk-trail";
import { seedDiveIntents } from "./dive-intents";
import { seedDiveRecency } from "./dive-recency";
import { seedDiveSiteCatalog } from "./dive-site-catalog";
import { seedDiveSites } from "./dive-sites";
import { seedDiverPortraits } from "./diver-portraits";
import { seedDiverTrail } from "./diver-trail";
import { seedDivers } from "./divers";
import { seedFrontDesk, seedFrontDeskLists } from "./front-desk";
import { seedGear } from "./gear";
import { seedHistory } from "./history";
import { seedHistoryCrew } from "./history-crew";
import { seedHistoryTimeline } from "./history-timeline";
import { seedHulls } from "./hulls";
import { seedInbox } from "./inbox";
import { seedLenses } from "./lenses";
import { seedMedicalAlert } from "./medical-alert";
import { seedMedicalReview } from "./medical-review";
import { seedMinimumSeats } from "./minimum-seats";
import { seedMixedBoat } from "./mixed-boat";
import { seedMoreTrips } from "./more-trips";
import { seedNitrox } from "./nitrox";
import { seedOpenInvoice } from "./open-invoice";
import { seedOrders } from "./orders";
import { seedPartnerReferrals } from "./partner-referrals";
import { seedPromos } from "./promos";
import { seedRecapDetails } from "./recap-details";
import { seedRecentRecaps } from "./recent-recaps";
import { seedRentalFit } from "./rental-fit";
import { seedRentalFleet } from "./rental-fleet";
import { seedRentalHistory } from "./rental-history";
import { seedReturningDivers } from "./returning-divers";
import { seedBoardingEvidence } from "./roll-call-evidence";
import { seedSafeCrew } from "./safe-crew";
import { seedSafetyDrills } from "./safety-drills";
import { seedSailedRecords } from "./sailed-records";
import { seedSelfDeclaredJoiners } from "./self-declared";
import { seedSharedDemoRecapPhoto } from "./shared-demo-recap-photo";
import { seedShopPick } from "./shop-pick";
import { seedShopVoice } from "./shop-voice";
import { seedMonthSightings, seedSightings } from "./sightings";
import { seedStaffRoster } from "./staff-roster";
import { seedTides } from "./tides";
import { seedTripLegs } from "./trip-legs";
import { seedTripStage } from "./trip-stage";
import { seedTrips } from "./trips";
import { seedWaiverEvidence } from "./waiver-evidence";
import { seedWaiverQuestions } from "./waiver-questions";
import { seedWaiverVersions } from "./waiver-versions";
import { seedWeeklyRun } from "./weekly-run";
import { seedWorkOrders } from "./work-orders";

/** A seeded shop is a named set of scenario groups (ADR 20261104-seed-is-one-context-and-named-sets); no step reads a flag. */
export type SeedSet = "demo" | "history";

export const SEED_SHAPES = {
  lean: ["demo"],
  history: ["demo", "history"],
} as const satisfies Record<string, readonly SeedSet[]>;

export type SeedShape = keyof typeof SEED_SHAPES;

/** Whether a shape holds a set. */
export function shapeHas(shape: SeedShape, set: SeedSet): boolean {
  const sets: readonly SeedSet[] = SEED_SHAPES[shape];
  return sets.includes(set);
}

type Seeded<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;

/** The one typed context, built by {@link seedTheBoard}; steps read fields here and return nothing a later step reads. */
type SeedContext = {
  shopId: string;
  shape: SeedShape;
  initialStaffRota: boolean;
  shop: { timezone: string; isDemo: boolean; isCanonical: boolean };
  staff: {
    owner: { id: string };
    instructor: { id: string };
    reliefInstructor: { id: string };
    /** Undefined only on a shop whose crew seed found no captain. */
    captainId: string | undefined;
    divemasterId: string | undefined;
  };
  cast: Seeded<typeof seedDivers>;
  /** The cast in slot order, for the steps that walk every diver. */
  customers: Seeded<typeof seedDivers>["all"][number][];
  catalog: Seeded<typeof seedCatalog>;
  sites: Seeded<typeof seedDiveSites>;
  trips: Seeded<typeof seedTrips>["tripRows"];
  bookings: Seeded<typeof seedBookings>;
};

/**
 * One crew member away next week, with a note (ADR 20260902-crew-requests-and-blackouts). Reset-owned, so a
 * spec's blackout never survives into the next test's board (ADR 20260815-per-test-private-shops).
 */
async function seedCrewAway(db: DbExecutor, shopId: string, personId: string): Promise<void> {
  // One non-teaching day inside the week the page opens on. The following
  // day has Discover Scuba and Refresher sessions that need this instructor.
  const from = shiftCalendarDate(
    calendarDateInTimezone(demoTodayDepartureStart(), DEMO_SHOP_TIMEZONE),
    3,
  );
  await db.insert(crewAvailabilityBlocks).values({
    shopId,
    personId,
    startsOn: from,
    endsOn: from,
    note: "Family trip",
    createdByPersonId: personId,
  });
}

/** The board every shape shares; each step reads rows earlier ones inserted, so the order is the fixture (ADR 20261104-seed-is-one-context-and-named-sets). */
async function seedTheBoard(
  db: DbExecutor,
  shopId: string,
  shape: SeedShape,
  initialStaffRota: boolean,
): Promise<SeedContext> {
  // Instructors and boats by name: the one key the pinned and minted shops share (emails differ per shop,
  // and the shop has two instructors).
  const boatByName = new Map(
    (
      await db
        .select({ id: boats.id, name: boats.name })
        .from(boats)
        .where(eq(boats.shopId, shopId))
    ).map((row) => [row.name, row.id]),
  );
  const instructorsByName = new Map(
    (
      await db
        .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
        .from(includingRemoved(peopleWithRemoved))
        .innerJoin(personRoles, eq(peopleWithRemoved.id, personRoles.personId))
        .where(and(eq(peopleWithRemoved.shopId, shopId), eq(personRoles.role, "instructor")))
    ).map((row) => [row.fullName, { id: row.id }]),
  );
  const instructor = instructorsByName.get(LEAD_INSTRUCTOR_NAME);
  const reliefInstructor = instructorsByName.get(RELIEF_INSTRUCTOR_NAME);
  if (!instructor) throw new Error("seed: lead instructor missing from stable staff");
  if (!reliefInstructor) throw new Error("seed: relief instructor missing from stable staff");
  // The owner skippers the three departures the one captain cannot (`cast.ts`'s `OWNER_NAME`).
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.fullName, OWNER_NAME)));
  if (!owner) throw new Error("seed: owner missing from stable staff");

  // Reset-owned, so `/api/test/reset` clears one worker's blackout before the next test.
  if (!initialStaffRota) await seedCrewAway(db, shopId, instructor.id);

  // Only the canonical demo pins primary keys (visual tests and printed URLs need them); minted and private
  // shops get random ids, since a literal id exists once per database.
  const [shopRow] = await db
    .select({ slug: shops.slug, timezone: shops.timezone, isDemo: shops.isDemo })
    .from(shops)
    .where(eq(shops.id, shopId));

  // Before any waiver: the release's version history, so "current" is version 3 (src/db/seed/waiver-versions.ts).
  await seedWaiverVersions(db, shopId);

  const cast = await seedDivers(db, shopId, instructor.id);
  await seedDiverPortraits(db, shopId, cast.all);
  const catalog = await seedCatalog(db, shopId);
  // A photo of its own on every course, none of them the cover or a site's.
  await seedCoursePhotos(db, shopId);
  // The catalog first: Molasses Reef records the template version it came from.
  await seedDiveSiteCatalog(db);
  const sites = await seedDiveSites(db, shopId);
  // Which NOAA station the two Key Largo sites read their tide from; the
  // ADR 20260907-noaa-tide-predictions.
  await seedTides(db, shopId);
  const isCanonical = shopRow?.slug === DEMO_SHOP_SLUG;
  const { tripRows, captainId, divemasterId } = await seedTrips(db, shopId, {
    pinTodayTrip: isCanonical,
    boatByName,
    instructor,
    reliefInstructor,
    courseRows: catalog.courseRows,
    courseIdByTitle: catalog.courseIdByTitle,
    discoverCourse: catalog.discoverCourse,
    openWaterCourse: catalog.openWaterCourse,
    siteByName: sites.siteByName,
    benwood: sites.benwood,
    french: sites.french,
  });
  await seedSafeCrew(db, shopId);
  const bookings = await seedBookings(db, shopId, {
    cast,
    tripRows,
    pinRecapBooking: isCanonical,
    recordedById: instructor.id,
  });

  return {
    shopId,
    shape,
    initialStaffRota,
    shop: {
      timezone: shopRow?.timezone ?? DEMO_SHOP_TIMEZONE,
      isDemo: shopRow?.isDemo ?? false,
      isCanonical,
    },
    staff: { owner, instructor, reliefInstructor, captainId, divemasterId },
    cast,
    customers: [...cast.all],
    catalog,
    sites,
    trips: tripRows,
    bookings,
  };
}

/** Today's reef boat: the board's first departure, which several stories hang on. */
function reefTrip(c: SeedContext) {
  const [reef] = c.trips;
  if (!reef) throw new Error("seed: reef trip missing");
  return reef;
}

/** The weekly run: the owner skippers, two guides lead; a busy standing crew member is replaced for that date. */
async function seedTheWeeklyRun(db: DbExecutor, c: SeedContext): Promise<void> {
  const { shopId } = c;
  const [skipper] = await db
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(people.id, personRoles.personId))
    .where(
      and(
        eq(people.shopId, shopId),
        eq(people.id, c.staff.owner.id),
        inArray(personRoles.role, [...STAFF_ROLES]),
      ),
    );
  const [assistant] = await db
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(people.id, personRoles.personId))
    .where(and(eq(people.shopId, shopId), eq(personRoles.role, "assistant_instructor")))
    .orderBy(people.fullName, people.id)
    .limit(1);
  const [divemaster] = await db
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(people.id, personRoles.personId))
    .where(and(eq(people.shopId, shopId), eq(personRoles.role, "divemaster")))
    .orderBy(people.fullName, people.id)
    .limit(1);
  // Everyone else on the crew, for a date a standing member is out on a
  // longer boat; the owner skippers, so she is not a relief.
  const reliefRows = await db
    .select({ id: people.id, fullName: people.fullName, role: personRoles.role })
    .from(people)
    .innerJoin(personRoles, eq(people.id, personRoles.personId))
    .where(
      and(
        eq(people.shopId, shopId),
        ne(people.id, c.staff.owner.id),
        inArray(personRoles.role, ["instructor", "assistant_instructor", "divemaster", "captain"]),
      ),
    )
    .orderBy(people.fullName);
  const reliefPool = [...new Set(reliefRows.map((row) => row.id))].map((id) => ({
    personId: id,
    roles: reliefRows.filter((row) => row.id === id).map((row) => row.role),
  }));
  // The assistant instructor and the shop's divemaster are the standing
  // guides.
  const standing = [assistant?.id, divemaster?.id].filter((id): id is string => !!id);
  await seedWeeklyRun(db, shopId, {
    initialStaffRota: c.initialStaffRota,
    skipperId: skipper?.id,
    divemasterIds: standing,
    reliefs: reliefPool.filter((relief) => !standing.includes(relief.personId)),
  });
  // Its next date sold out, with a wait list (src/db/seed/booth.ts).
  await fillWeeklyRun(db, shopId);
}

type SeedStep = {
  set: SeedSet;
  run: (db: DbExecutor, c: SeedContext) => Promise<unknown>;
};
const demo = (run: SeedStep["run"]): SeedStep => ({ set: "demo", run });
const history = (run: SeedStep["run"]): SeedStep => ({ set: "history", run });

/** The rest of the day, in order: `nextCreatedAt` is shared, so a new scenario is a new entry, usually late and adds-only. */
const THE_DAY: readonly SeedStep[] = [
  demo((db, c) =>
    seedMoreTrips(db, c.shopId, {
      customers: c.customers,
      siteByName: c.sites.siteByName,
      courseRows: c.catalog.courseRows,
      instructorId: c.staff.instructor.id,
      captainId: c.staff.captainId,
      divemasterId: c.staff.divemasterId,
      waiverTemplate: c.bookings.waiverTemplate,
    }),
  ),
  // Trip tags (ADR 20260904-reef-all-the-way-down), after `seedMoreTrips`, matched by title.
  demo((db, c) => seedLenses(db, c.shopId)),
  demo((db, c) => seedPromos(db, c.shopId, c.bookings.promoRedemptionBooking)),
  demo((db, c) =>
    seedNitrox(db, {
      shopId: c.shopId,
      cast: c.cast,
      wreck: c.bookings.wreck,
      bookingRows: c.bookings.bookingRows,
      reviewerId: c.staff.instructor.id,
    }),
  ),
  demo((db, c) => seedRentalFit(db, c.shopId, c.customers)),
  // The rental fleet on the wall, after the bookings so a few units can be
  // reserved against the upcoming wreck trip (ADR 20260815-minimal-gear-register).
  demo((db, c) =>
    seedGear(db, c.shopId, {
      timezone: c.shop.timezone,
      tripRows: c.trips,
      bookingRows: c.bookings.bookingRows,
    }),
  ),
  // The bench: tickets on customers' own gear and on one of those units, so
  // after `seedGear` (ADR 20261008-gear-work-orders).
  demo((db, c) =>
    seedWorkOrders(db, c.shopId, {
      timezone: c.shop.timezone,
      customers: c.customers,
      technicianPersonId: c.staff.instructor.id,
    }),
  ),
  demo((db, c) =>
    seedCounterRental(db, c.shopId, { timezone: c.shop.timezone, divers: c.customers }),
  ),
  // Interests off the public course pages. After the catalog and the divers, so the
  // one interest that links to an existing diver has somebody to link to.
  demo((db, c) =>
    seedCourseInquiries(db, c.shopId, { courseIdByTitle: c.catalog.courseIdByTitle }),
  ),
  // Dive requests on dates with nothing on the board (src/lib/bookings/date-requests.ts).
  demo((db, c) => seedDateRequests(db, c.shopId)),
  // Inbox replies (ADR 20260907-two-way-inbox), after the divers they name.
  demo((db, c) => seedInbox(db, c.shopId, c.customers, c.staff.instructor.id)),
  // The desk's lists — the last-minute list and the charter's wait list — then
  // the confirmations every shape carries.
  history((db, c) =>
    seedFrontDeskLists(db, c.shopId, {
      cast: c.cast,
      tripRows: c.trips,
      bookingRows: c.bookings.bookingRows,
    }),
  ),
  demo((db, c) =>
    seedFrontDesk(db, c.shopId, { tripRows: c.trips, bookingRows: c.bookings.bookingRows }),
  ),
  // The trailing sailed quarter, for owner reporting.
  history((db, c) => seedHistory(db, c.shopId, c.staff.instructor.id)),
  history((db, c) =>
    seedHistoryCrew(db, c.shopId, c.shop.timezone, c.initialStaffRota, [
      { personId: c.staff.owner.id, tripRole: "crew", staffRole: "owner" },
      { personId: c.staff.reliefInstructor.id, tripRole: "instructor", staffRole: "instructor" },
    ]),
  ),
  history((db, c) =>
    seedHistoryTimeline(
      db,
      c.shopId,
      [
        c.staff.owner.id,
        c.staff.instructor.id,
        c.staff.reliefInstructor.id,
        c.staff.captainId,
        c.staff.divemasterId,
      ].filter((id): id is string => !!id),
    ),
  ),
  history((db, c) => seedReturningDivers(db, c.shopId, c.staff.instructor.id, c.customers)),
  history((db, c) => seedDawnPayments(db, c.shopId, c.staff.instructor.id)),
  history((db, c) => seedDeskFollowThrough(db, c.shopId, c.staff.instructor.id)),
  // What the boats, crew and rental fleet actually did on those sailed days.
  history((db, c) => seedSailedRecords(db, c.shopId)),
  history((db, c) => seedRecapDetails(db, c.shopId, c.staff.instructor.id)),
  history((db, c) => seedRentalFleet(db, c.shopId)),
  history((db, c) =>
    seedRentalHistory(
      db,
      c.shopId,
      c.customers.map((person) => person.id),
    ),
  ),
  history((db, c) => seedRecentRecaps(db, c.shopId)),
  history(async (db, c) => {
    if (c.shop.isDemo) await seedSharedDemoRecapPhoto(db, c.shopId, reefTrip(c).id);
  }),
  // Billing states back-fill never produces: refunded, void, uncollectible, retail lines (src/db/seed/orders.ts).
  history((db, c) =>
    seedOrders(db, c.shopId, { customers: c.customers, createdByPersonId: c.staff.instructor.id }),
  ),
  // Private notes and departure activity on today's reef boat (src/db/seed/desk-trail.ts); annotation only.
  history((db, c) =>
    seedDeskTrail(db, c.shopId, {
      trip: reefTrip(c),
      roster: c.bookings.bookingRows,
      divers: c.customers,
      actorPersonId: c.staff.instructor.id,
    }),
  ),
  // One `open` unpaid seat for the Overview's money fact (src/db/seed/open-invoice.ts); paid or refunded would gate the seat.
  history((db, c) =>
    seedOpenInvoice(db, c.shopId, {
      trip: reefTrip(c),
      roster: c.bookings.bookingRows,
      divers: c.customers,
      createdByPersonId: c.staff.instructor.id,
    }),
  ),

  // Adds-only from here: four cert-gated departures and the course carve-out; nothing earlier moves.
  demo((db, c) =>
    seedCertGates(db, c.shopId, {
      customers: c.customers,
      siteByName: c.sites.siteByName,
      courseRows: c.catalog.courseRows,
      instructorId: c.staff.instructor.id,
      captainId: c.staff.captainId,
      divemasterId: c.staff.divemasterId,
      ownerId: c.staff.owner.id,
      waiverTemplate: c.bookings.waiverTemplate,
    }),
  ),
  // Two buddy teams on today's reef trip and their `formed` entries, no roll call (ADR 20260804-buddy-teams).
  demo((db, c) =>
    seedBuddyPairs(db, c.shopId, {
      customers: c.customers,
      tripRows: c.trips,
      bookingRows: c.bookings.bookingRows,
      // Keiko when the crew seed found her; the instructor otherwise (the type
      // allows an undefined divemaster even though the demo cast always has one).
      pairedByPersonId: c.staff.divemasterId ?? c.staff.instructor.id,
    }),
  ),
  // Tomorrow's departure with every gate firing, for a five-reason counter card (src/db/seed/counter-blockers.ts).
  demo((db, c) =>
    seedCounterBlockers(db, c.shopId, {
      siteByName: c.sites.siteByName,
      captainId: c.staff.captainId,
      divemasterId: c.staff.divemasterId,
      ownerId: c.staff.owner.id,
      assistingInstructorId: c.staff.instructor.id,
    }),
  ),
  // A short minimum-head-count run four days out (src/db/seed/minimum-seats.ts).
  demo((db, c) =>
    seedMinimumSeats(db, c.shopId, {
      siteByName: c.sites.siteByName,
      captainId: c.staff.captainId,
      divemasterId: c.staff.divemasterId,
      ownerId: c.staff.owner.id,
    }),
  ),
  // Two list-only joiners with self-declarations (src/db/seed/self-declared.ts); no seat moves.
  history((db, c) => seedSelfDeclaredJoiners(db, c.shopId)),
  // A column on existing seats, gating nothing (ADR 20260821-currency-is-what-catches-people).
  demo((db, c) => seedDiveRecency(db, c.shopId)),
  // Dive intents on today's reef departure, a column only.
  demo((db, c) => seedDiveIntents(db, c.shopId)),
  // Which partner's link sent a seat — beside the recency answers, and written
  // the same way: a column on bookings that already exist.
  demo((db, c) => seedPartnerReferrals(db, c.shopId)),
  // Course material links and one finished student (src/db/seed/course-materials.ts).
  demo((db, c) => seedCourseMaterials(db, c.shopId, { instructorId: c.staff.instructor.id })),
  // A month of the crew's sighting log; read by no readiness or head count.
  demo((db, c) => seedSightings(db, c.shopId)),
  demo((db, c) => seedMonthSightings(db, c.shopId)),
  demo((db, c) => seedConservation(db, c.shopId, c.staff.instructor.id)),
  demo((db, c) => seedSafetyDrills(db, c.shopId)),
  // A snorkeler and a rider on today's reef boat (ADR 20261007-participant-types).
  demo((db, c) =>
    seedMixedBoat(db, c.shopId, {
      reef: reefTrip(c),
      waiverTemplate: c.bookings.waiverTemplate,
      recordedById: c.staff.instructor.id,
    }),
  ),
  // The desk's per-diver trail (src/db/seed/diver-trail.ts); last of the adds-only group, as it reads every sold seat.
  demo((db, c) =>
    seedDiverTrail(db, c.shopId, {
      roster: c.bookings.bookingRows,
      divers: c.customers,
      // Instructor, then the divemaster and captain when the crew seed found
      // them — the trail rotates through the crew in that order.
      actorPersonIds: [c.staff.instructor.id, c.staff.divemasterId, c.staff.captainId].filter(
        (id): id is string => typeof id === "string",
      ),
    }),
  ),
  // The boat at sea mid roll call (src/db/seed/boat-at-sea.ts): after every seating, before the stage taps.
  history((db, c) => seedBoatAtSea(db, c.shopId)),
  // The booth's stories (src/db/seed/booth.ts): after the boat at sea, before the course forms are worded.
  history((db, c) => seedBoothStories(db, c.shopId)),
  // Stage taps relative to each departure (ADR 20260904-reef-all-the-way-down; `demoStageTaps`), after plans have sites.
  demo(async (db, c) => {
    if (c.staff.captainId) await seedTripStage(db, c.shopId, c.staff.captainId);
  }),
  // Updates-only: non-default boat legs (src/db/seed/trip-legs.ts), before the waiver seal; `lean` shops go without.
  history((db, c) => seedTripLegs(db, c.shopId)),

  // A status-only medical-review hold: a fail-closed waiver path without health answers. Production medical
  // handling: H-20260730-jurisdiction-waiver-text-medical, H-20260730-evidence-retention-period-deletion, H-20260724-current-typed-name-explicit.
  demo((db, c) =>
    seedMedicalReview(db, {
      shopId: c.shopId,
      waiverTemplate: c.bookings.waiverTemplate,
      tripRows: c.trips,
      reviewerId: c.staff.instructor.id,
      canonical: c.shop.isCanonical,
    }),
  ),
  // The morning handoff on today's reef boat (src/db/seed/desk-handoff.ts), written by the instructor so the
  // owner is behind; after every scenario that can block a diver here.
  history((db, c) =>
    seedDeskHandoff(db, c.shopId, {
      trip: reefTrip(c),
      roster: c.bookings.bookingRows,
      actorPersonId: c.staff.instructor.id,
    }),
  ),
  // Course form wording and a paper signature per booked student (src/db/seed/course-form-wording.ts).
  history((db, c) =>
    seedCourseFormWording(db, c.shopId, { recordedByPersonId: c.staff.instructor.id }),
  ),
  // The weekly run (src/db/seed/weekly-run.ts), after every scenario that crews a departure.
  history(seedTheWeeklyRun),
  // Local counter receipts and the accounting trail for the orders above,
  // including the dive card sold by the booth story.
  history((db, c) => seedCounterReceipts(db, c.shopId, c.staff.instructor.id, c.customers)),
  history((db, c) => seedCollectionHistory(db, c.shopId)),
  history((db, c) => seedBookingCollections(db, c.shopId, c.staff.instructor.id)),
  // Hulls and lenses on every boat day (src/db/seed/hulls.ts), so Reports' splits add up.
  history((db, c) => seedHulls(db, c.shopId)),
  history((db, c) => seedLenses(db, c.shopId)),

  // The shop's questions and one release answering them.
  demo((db, c) => seedWaiverQuestions(db, c.shopId)),
  // One diver's medical alert for the crew on tomorrow's boat.
  demo((db, c) => seedMedicalAlert(db, c.shopId)),
  // Truly last: signature dates and integrity seals (src/db/seed/waiver-evidence.ts). Nothing may write a waiver row after.
  demo((db, c) => seedWaiverEvidence(db, c.shopId)),
  // Adds-only: the shop's replies under its reviews and one note to a departure's
  // divers (src/db/seed/shop-voice.ts). Writes no waiver row.
  demo((db, c) => seedShopVoice(db, c.shopId, c.staff.owner.id)),
  demo((db, c) => (c.initialStaffRota ? seedStaffRoster(db, c.shopId) : Promise.resolve())),
  // Updates-only, last: the shop features its first-timer course, found by title now that the
  // catalog exists and re-found on every reset, which gives each course a new id.
  demo((db, c) => seedShopPick(db, c.shopId)),
  demo((db, c) => seedBoardingEvidence(db, c.shopId)),
];

/** The resettable half: the board, then each {@link THE_DAY} entry whose set the shape holds, in order. */
export async function seedDemoSchedule(
  db: DbExecutor,
  shopId: string,
  shape: SeedShape,
  options: {
    initialStaffRota?: boolean;
    onTiming?: (phase: string, durationMs: number) => void;
  } = {},
): Promise<void> {
  const boardStart = options.onTiming ? performance.now() : 0;
  const context = await seedTheBoard(db, shopId, shape, options.initialStaffRota === true);
  options.onTiming?.("schedule.board", performance.now() - boardStart);
  for (const [index, step] of THE_DAY.entries()) {
    if (!shapeHas(shape, step.set)) continue;
    const start = options.onTiming ? performance.now() : 0;
    await step.run(db, context);
    options.onTiming?.(`schedule.step.${index}`, performance.now() - start);
  }
}
