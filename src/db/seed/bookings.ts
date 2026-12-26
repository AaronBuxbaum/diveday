import { eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { paymentEntries } from "@/db/money/payments";
import {
  bookingPaymentEvents,
  bookings,
  computerDiveProfiles,
  computerDives,
  computerImportBatches,
  type peopleWithRemoved,
  recapPhotos,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import { SAMPLE_PROFILE } from "@/lib/after-the-dive/dive-profile-sample";
import { demoEmail } from "@/lib/messages/simulator-email";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import type { Cast } from "./cast";
import { DEMO_SHOP_TIMEZONE, nextCreatedAt } from "./clock";
import { DEMO_RECAP_BOOKING_ID } from "./identifiers";
import { commonsImage } from "./images";
import { paperRelease, signingNames } from "./paper-release";

/**
 * **Who co-signs a minor's release in the demo** (ADR
 * 20260907-guardian-co-signature), keyed by the diver's own name.
 *
 * The seeded thirteen-year-old is on today's reef boat, and a release she gave
 * alone is a readiness blocker — correctly, and permanently. A demo whose one
 * minor can never board teaches the wrong lesson: what a shop actually sees is
 * a parent's signature beside hers, which is also the only way the co-signature
 * itself appears anywhere a screenshot can find it. Her father is already on
 * her record as her emergency contact, so the demo says the same thing twice
 * rather than inventing a second family.
 *
 * A minor added to the cast without an entry here fails the seed loudly below,
 * rather than quietly joining the boat as a blocked diver nobody meant to seed.
 */
const DEMO_GUARDIANS: Record<string, { name: string; relationship: "parent" | "legal_guardian" }> =
  {
    "Lena Fischer": { name: "Jonas Fischer", relationship: "parent" },
  };

/**
 * **Who sails on today's reef boat**, by position in `customerDefs`. Nine
 * divers, in the order every roster-indexed scenario reads them.
 *
 * The thirteen-year-old (Lena Fischer, 2) is among them: the reef boat is a
 * day boat at every hour the demo is seeded (`demoTodayDepartureStart` never
 * sails it after the day boats), so she is never aboard a night boat.
 */
export const DEMO_REEF_DIVER_INDEXES: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
/**
 * A fixed booking id on the seeded reef trip, so a signed recap link can be
 * minted deterministically for the demo (visual tests, screenshots) without
 * querying a random-uuid booking out of the running server. Real bookings keep
 * their `defaultRandom` ids; only this one demo row is pinned.
 */

/**
 * The pinned recap diver's own dive computer, imported by staff the way the Computer dives page
 * does it, so the canonical demo's recap shows a depth chart. The profile is the one the marketing
 * drawings use: demo data in a fictional shop, never presented as a real dive.
 */
async function seedRecapComputerDive(
  db: DbExecutor,
  shopId: string,
  personId: string,
  tripStartsAt: Date,
) {
  const [batch] = await db
    .insert(computerImportBatches)
    .values({
      shopId,
      personId,
      requestKey: "demo-recap-computer",
      selectionHash: "demo-recap-computer",
      importedCount: 1,
      skippedCount: 0,
    })
    .returning();
  if (!batch) throw new Error("seed: failed to insert demo computer batch");
  const lastSample = SAMPLE_PROFILE[SAMPLE_PROFILE.length - 1];
  const [dive] = await db
    .insert(computerDives)
    .values({
      shopId,
      personId,
      batchId: batch.id,
      fingerprint: "demo-recap-computer-dive",
      record: {
        sourceFormat: "uddf",
        sourceId: "demo-recap-1",
        device: "Shearwater Perdix",
        localDate: calendarDateInTimezone(tripStartsAt, DEMO_SHOP_TIMEZONE),
        localStart: null,
        startInstant: null,
        offsetMinutes: null,
        durationSeconds: lastSample?.seconds ?? null,
        maxDepthMeters: Math.max(...SAMPLE_PROFILE.map((sample) => sample.meters)),
        gases: [],
        tanks: [],
        warnings: [],
        sourceUnits: { depth: "m", temperature: "C", pressure: null },
      },
    })
    .returning();
  if (!dive) throw new Error("seed: failed to insert demo computer dive");
  await db.insert(computerDiveProfiles).values({
    shopId,
    personId,
    diveId: dive.id,
    samples: SAMPLE_PROFILE.map((sample) => ({
      seconds: sample.seconds,
      depthMeters: sample.meters,
      temperatureC: sample.meters > 12 ? 26 : 28,
    })),
  });
}

type Seat = typeof bookings.$inferSelect;
type Trip = typeof tripsWithDeleted.$inferSelect;
type Customer = typeof peopleWithRemoved.$inferSelect;

type SeatPayment = {
  booking: Seat | undefined;
  status: "paid" | "deposit_paid";
  amountCents: number;
};

/**
 * Later sailings carry their own regulars — divers 10 and up, never the ten
 * who crew today's boat. Today's roster and its readiness counts are asserted
 * exactly; a name added to it changes what the departure board says.
 *
 * The remaining-seat counts these produce are load-bearing too. "N spots
 * left" is how e2e picks a trip out of the schedule, so no seeded trip may
 * leave six seats (a spec creates its own six-seat boat), only the reef trip
 * may leave three, and only the wreck charter may read Full.
 */
const LATER_ROSTERS: Array<[string, number[]]> = [
  ["Two-Tank Reef — Benwood & Elbow", [10, 11, 12]],
  ["Afternoon Two-Tank — French Reef", [13, 14, 15]],
  ["Nitrox Diver — classroom & two dives", [16, 17]],
  ["Night Diver — two evenings", [13]],
  ["Deep Diver — Spiegel Grove & the wall", [17]],
];

function rosterSeats(
  customers: readonly Customer[],
  tripRows: readonly Trip[],
  { reef, night, wreck }: { reef: Trip; night: Trip; wreck: Trip },
  pinRecapBooking: boolean,
) {
  return [
    // The first reef booking is pinned (canonical demo only) so a recap link can
    // be minted deterministically for the visual tests.
    ...DEMO_REEF_DIVER_INDEXES.map((customerIndex) => customers[customerIndex])
      .filter((c) => c !== undefined)
      .map((c, index) => ({
        tripId: reef.id,
        personId: c.id,
        ...(index === 0 && pinRecapBooking ? { id: DEMO_RECAP_BOOKING_ID } : {}),
      })),
    ...customers.slice(4, 7).map((c) => ({ tripId: night.id, personId: c.id })),
    ...customers.slice(0, 10).map((c) => ({ tripId: wreck.id, personId: c.id })),
    ...LATER_ROSTERS.flatMap(([title, indexes]) => {
      const trip = tripRows.find((row) => row.title === title);
      if (!trip) return [];
      return indexes
        .map((index) => customers[index])
        .filter((person) => person !== undefined)
        .map((person) => ({ tripId: trip.id, personId: person.id }));
    }),
  ];
}

function seatFinder(
  seats: readonly Seat[],
  tripRows: readonly Trip[],
  customers: readonly Customer[],
) {
  const onTrip = (trip: Trip | undefined, personIndex: number) =>
    seats.find((seat) => seat.tripId === trip?.id && seat.personId === customers[personIndex]?.id);
  return {
    onTrip,
    titled: (tripTitle: string, personIndex: number) =>
      onTrip(
        tripRows.find((row) => row.title === tripTitle),
        personIndex,
      ),
  };
}

type SeatFinder = ReturnType<typeof seatFinder>;

// H-20260724-one-person-per-email demo: the counter seated one night-trip
// diver off its name prompt under a different name than the record it
// picked, so the seat carries the identity-unconfirmed flag. The roster shows
// the fail-closed "Confirm identity" gate until staff vouch for it — the
// diver can't board on the matched person's evidence. Reuses the booking's own createdAt so nothing new
// is stamped against the clock. The diver is already blocked (no Night
// specialty), so this adds a blocker rather than flipping a ready seat.
async function flagUnconfirmedIdentity(db: DbExecutor, seat: Seat): Promise<void> {
  await db
    .update(bookings)
    .set({
      identityUnconfirmedAt: seat.createdAt,
      // The name the counter typed, which the staff check shows beside the
      // record it was matched to.
      identityBookedAs: "Hana Park",
    })
    .where(eq(bookings.id, seat.id));
}

// Payment demo, spread across the boats a visitor actually looks at — not
// just the pay-to-board wreck charter. Reef and Night don't require payment
// to board (requiresPayment is wreck-only), so these rows never change who
// can board; they exist so Reports shows real revenue for the current month
// instead of $0, including on a freshly minted "try the demo" shop, which
// never runs seedHistory's back-fill.
function headlineAndLaterPayments(
  findSeat: SeatFinder,
  { reef, night, wreck }: { reef: Trip; night: Trip; wreck: Trip },
): SeatPayment[] {
  return [
    // Wreck: a solid majority paid or on deposit, a few still owing 5 days out.
    { booking: findSeat.onTrip(wreck, 1), status: "paid", amountCents: 18_000 },
    { booking: findSeat.onTrip(wreck, 0), status: "deposit_paid", amountCents: 6_000 },
    { booking: findSeat.onTrip(wreck, 2), status: "paid", amountCents: 18_000 },
    { booking: findSeat.onTrip(wreck, 5), status: "paid", amountCents: 18_000 },
    { booking: findSeat.onTrip(wreck, 6), status: "deposit_paid", amountCents: 6_000 },
    // Reef: today's busy boat, paid ahead of the dock like a real morning.
    { booking: findSeat.onTrip(reef, 1), status: "paid", amountCents: 12_000 },
    { booking: findSeat.onTrip(reef, 2), status: "paid", amountCents: 12_000 },
    { booking: findSeat.onTrip(reef, 3), status: "paid", amountCents: 12_000 },
    { booking: findSeat.onTrip(reef, 5), status: "deposit_paid", amountCents: 4_000 },
    { booking: findSeat.onTrip(reef, 6), status: "paid", amountCents: 12_000 },
    { booking: findSeat.onTrip(reef, 7), status: "paid", amountCents: 12_000 },
    // Night: quiet boat, still a couple of paid seats.
    { booking: findSeat.onTrip(night, 5), status: "paid", amountCents: 9_500 },
    { booking: findSeat.onTrip(night, 6), status: "deposit_paid", amountCents: 3_500 },
    // Later sailings this month.
    {
      booking: findSeat.titled("Two-Tank Reef — Benwood & Elbow", 10),
      status: "paid",
      amountCents: 12_000,
    },
    {
      booking: findSeat.titled("Two-Tank Reef — Benwood & Elbow", 11),
      status: "deposit_paid",
      amountCents: 4_000,
    },
    {
      booking: findSeat.titled("Afternoon Two-Tank — French Reef", 13),
      status: "paid",
      amountCents: 11_000,
    },
    {
      booking: findSeat.titled("Afternoon Two-Tank — French Reef", 15),
      status: "deposit_paid",
      amountCents: 3_500,
    },
    {
      booking: findSeat.titled("Nitrox Diver — classroom & two dives", 16),
      status: "paid",
      amountCents: 19_500,
    },
    {
      booking: findSeat.titled("Night Diver — two evenings", 13),
      status: "paid",
      amountCents: 9_500,
    },
    {
      booking: findSeat.titled("Deep Diver — Spiegel Grove & the wall", 17),
      status: "deposit_paid",
      amountCents: 5_000,
    },
  ];
}

async function seedSeatPayments(
  db: DbExecutor,
  shopId: string,
  tripRows: readonly Trip[],
  paymentPlan: readonly SeatPayment[],
): Promise<void> {
  // A course seat for a session in a later month than this one is not paid
  // yet: money taken this month on a course that sails next month put
  // "Courses $340" under Money in by line beside "Courses $195" by kind of
  // trip, two figures for one month's courses. The demo's course seats are
  // paid in the month their session
  // runs, so the two agree.
  const thisMonth = calendarDateInTimezone(nowDate(), DEMO_SHOP_TIMEZONE).slice(0, 7);
  const paidThisMonth = (booking: { tripId: string }) => {
    const trip = tripRows.find((row) => row.id === booking.tripId);
    return (
      !trip?.courseId ||
      calendarDateInTimezone(trip.startsAt, DEMO_SHOP_TIMEZONE).slice(0, 7) <= thisMonth
    );
  };
  const paymentSeed = paymentPlan.flatMap(({ booking, status, amountCents }) =>
    booking && paidThisMonth(booking) ? [{ bookingId: booking.id, status, amountCents }] : [],
  );
  if (paymentSeed.length > 0) {
    await db
      .insert(bookingPaymentEvents)
      .values(paymentEntries(paymentSeed.map((row) => ({ shopId, currency: "usd", ...row }))));
  }
}

async function seedReefRecap(
  db: DbExecutor,
  shopId: string,
  reefTripId: string,
  recapBookingId: string | undefined,
): Promise<void> {
  // Post-trip recap demo: a crew shout-out on the pinned reef trip and a couple
  // of diver photos on the pinned recap booking, so /recap/[token] shows the
  // shout-out block and the photo strip out of the box.
  //
  // The words name no shop. This seed runs for the canonical demo and for every
  // shop minted through privateShop (a mint through /api/test/shop) (ADR
  // 20260815-per-test-private-shops), so a shop name baked in here turns up on a
  // recap belonging to a shop of another name.
  await db
    .update(tripsWithDeleted)
    .set({
      recapShoutout:
        "What a day on the water — glassy surface and a curious green turtle on the second tank. Thanks for diving with us, and tag us in your shots!",
    })
    .where(eq(tripsWithDeleted.id, reefTripId));
  if (!recapBookingId) throw new Error("seed: recap booking missing from reef roster");
  // Two photos uploaded in one statement would share one `createdAt`, and
  // every reader orders by it alone, so the recap page (newest first) and the
  // seed-shared-recap-photo test route (oldest first) each picked an arbitrary
  // one: the visual baseline of /recap swapped the two tiles between runs.
  // Real uploads are separate requests a moment apart; the seed says so.
  const photoUploadedAt = nowDate().getTime();
  await db.insert(recapPhotos).values([
    {
      shopId,
      bookingId: recapBookingId,
      tripId: reefTripId,
      imageUrl: commonsImage("French Angelfish Molasses Reef 20080309.jpg"),
      caption: "French angelfish cruising the coral",
      createdAt: new Date(photoUploadedAt - 2 * 60_000),
    },
    {
      shopId,
      bookingId: recapBookingId,
      tripId: reefTripId,
      imageUrl: commonsImage("Blue Parrotfish on Molasses Outer Reef, Key Largo (15274849398).jpg"),
      caption: "A whole squad of blue tangs",
      createdAt: new Date(photoUploadedAt - 60_000),
    },
  ]);
}

// A real booking never sits with zero waiver activity: the live
// booking-creation flow issues a waiver request the instant a diver joins a
// trip (issueWaiverOnJoin). The seed mirrors that so every upcoming booking
// already has a waiver on file — except the reef trip's first-booked diver
// (the pinned recap booking above), who stays genuinely unsent. That one
// holdout is the shop's real-world straggler — a request that quietly never
// went out — and it's what keeps the "click Send waiver" flows (staff UI,
// e2e) demonstrable.
//
// Most divers fill out their waiver before the boat leaves — that's the
// norm at a real front desk, not the exception — so the seed signs it for
// the large majority of upcoming bookings. A signature is effective for the
// *person*, not just the one booking (effectiveWaiverForBooking in
// src/lib/waivers/waivers.ts reuses a diver's latest completed waiver across every
// trip they're on), so today's reef roster (customers 1-8; customer[0]
// Priya is the deliberate holdout above) gets signed too. That still leaves
// today's boat with one diver flagged "Readiness needs attention" — a
// realistic morning, not an empty one (see e2e/manifest.spec.ts and
// e2e/check-in.spec.ts, both keyed on Priya specifically). Wreck and Night
// stay genuinely mixed regardless: wreck also gates on AOW + Deep +
// verified nitrox + payment, and night on the Night specialty, so signing a
// waiver alone clears at most one wreck seat (customer[1], already fully
// carded and paid) and never touches night's specialty gate.
function signedAtTheDesk(
  findSeat: SeatFinder,
  { reef, wreck }: { reef: Trip; wreck: Trip },
): Set<string> {
  return new Set(
    [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((index) => findSeat.onTrip(reef, index)?.id),
      findSeat.onTrip(wreck, 9)?.id,
      findSeat.titled("Two-Tank Reef — Benwood & Elbow", 10)?.id,
      findSeat.titled("Afternoon Two-Tank — French Reef", 13)?.id,
      findSeat.titled("Nitrox Diver — classroom & two dives", 16)?.id,
    ].filter((id): id is string => id !== undefined),
  );
}

/**
 * The guardian half of a seeded release, for the divers the rule asks it of
 * (`src/lib/people/guardian.ts`) — and nothing at all for everybody else.
 */
function guardianColumns(customers: readonly Customer[], personId: string, signedAt: Date) {
  const person = customers.find((customer) => customer.id === personId);
  // The zone is the canonical demo's; a minted shop may sit elsewhere, and a
  // day either way cannot turn a thirteen-year-old into an adult.
  if (
    !guardianSignatureRequired(
      person?.dateOfBirth,
      signingDate(signedAt, DEMO_SHOP_TIMEZONE),
      false,
    )
  ) {
    return {};
  }
  const guardian = person && DEMO_GUARDIANS[person.fullName];
  if (!guardian) {
    throw new Error(
      `seed: ${person?.fullName ?? personId} is a minor with a signed release and no guardian in DEMO_GUARDIANS`,
    );
  }
  return {
    guardianName: guardian.name,
    guardianRelationship: guardian.relationship,
    guardianEmail: demoEmail(guardian.name),
    guardianSignatureMethod: "in_person_attested" as const,
    guardianConsentedAt: signedAt,
    guardianSignedAt: signedAt,
  };
}

async function seedUpcomingWaivers(
  db: DbExecutor,
  shopId: string,
  ctx: {
    seats: readonly Seat[];
    signedSeatIds: ReadonlySet<string>;
    customers: readonly Customer[];
    recordedById: string;
  },
) {
  const { seats, signedSeatIds, customers, recordedById } = ctx;
  const waiverTemplate = await getCurrentWaiverTemplate(db, shopId);
  if (!waiverTemplate) throw new Error("seed: waiver template missing before upcoming waivers");
  const signedName = await signingNames(db, shopId);
  const upcomingWaiverRows = seats.map((booking) => {
    const createdAt = nextCreatedAt();
    const signed = signedSeatIds.has(booking.id);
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
      ...(signed
        ? {
            ...paperRelease(createdAt, recordedById, signedName(booking.personId)),
            ...guardianColumns(customers, booking.personId, createdAt),
          }
        : {}),
    };
  });
  if (upcomingWaiverRows.length > 0) await db.insert(waiverRecords).values(upcomingWaiverRows);
  return waiverTemplate;
}

/**
 * Who is booked on what, and everything that follows from a seat being taken:
 * the payment or deposit against it, the waiver request it triggers, the recap
 * material for the trip that already sailed, and the shop's discount codes.
 *
 * The spread is the point — a busy reef trip, a quiet night dive, a sold-out
 * wreck, and a fresh listing with nobody on it yet — and so are the holdouts:
 * one diver whose waiver request quietly never went out, and one seat the
 * counter matched off its name prompt under a different name, which the
 * roster shows as a fail-closed "Confirm identity" gate.
 */
export async function seedBookings(
  db: DbExecutor,
  shopId: string,
  ctx: {
    cast: Cast<typeof peopleWithRemoved.$inferSelect>;
    tripRows: (typeof tripsWithDeleted.$inferSelect)[];
    pinRecapBooking: boolean;
    /** The staffer who took the paper releases at the counter. */
    recordedById: string;
  },
) {
  const { cast, tripRows, pinRecapBooking, recordedById } = ctx;
  const customers = cast.all;
  // Booking spread: busy reef trip, quiet night dive, sold-out wreck, fresh listing.
  const [reef, night, wreck] = tripRows;
  if (!reef || !night || !wreck) throw new Error("seed: failed to insert demo trips");

  const bookingRows_ = await db
    .insert(bookings)
    .values(
      rosterSeats(customers, tripRows, { reef, night, wreck }, pinRecapBooking).map((row) => ({
        bookedAs: "diver" as const,
        shopId,
        status: "booked" as const,
        createdAt: nextCreatedAt(),
        ...row,
      })),
    )
    .returning();

  const recapBooking = bookingRows_.find((b) => b.id === DEMO_RECAP_BOOKING_ID);
  if (recapBooking) await seedRecapComputerDive(db, shopId, recapBooking.personId, reef.startsAt);

  const nightIdentityBooking = bookingRows_.find(
    (b) => b.tripId === night.id && b.personId === cast.june.id,
  );
  if (nightIdentityBooking) await flagUnconfirmedIdentity(db, nightIdentityBooking);

  const findSeat = seatFinder(bookingRows_, tripRows, customers);
  await seedSeatPayments(
    db,
    shopId,
    tripRows,
    headlineAndLaterPayments(findSeat, { reef, night, wreck }),
  );

  // The first reef booking carries the recap photos. On the canonical demo this
  // is the pinned id; on a minted demo it's whatever random id that booking got.
  const recapBookingId = bookingRows_.find(
    (b) => b.tripId === reef.id && b.personId === cast.priya.id,
  )?.id;
  await seedReefRecap(db, shopId, reef.id, recapBookingId);

  const waiverTemplate = await seedUpcomingWaivers(db, shopId, {
    seats: bookingRows_.filter((booking) => booking.id !== recapBookingId),
    signedSeatIds: signedAtTheDesk(findSeat, { reef, wreck }),
    customers,
    recordedById,
  });

  return {
    bookingRows: bookingRows_,
    wreck,
    waiverTemplate,
    // A fully paid booking, available to the promo scenario so its seeded
    // redemption agrees with the booking's payment state.
    promoRedemptionBooking: findSeat.onTrip(wreck, 1) ?? bookingRows_[0],
  };
}
