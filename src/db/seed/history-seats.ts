import type { DbExecutor } from "@/db/client";
import type { SeedTip } from "@/db/money/tips";
import { bookings, tripReviews, type tripsWithDeleted, waiverRecords } from "@/db/schema";
import type { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import { type RollCallCheckpoint, rollCallCheckpoints } from "@/lib/boarding/manifests";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { seedArrivals } from "./arrivals";
import { DEMO_SHOP_TIMEZONE, withinDeskHours } from "./clock";
import { paperRelease, signingNames } from "./paper-release";
import { type SeedRollCallEvidenceInput, seedRollCallEvidence } from "./roll-call-evidence";

export type HistorySeatPlan = {
  shopId: string;
  tripId: string;
  personId: string;
  status: "dived" | "no_show" | "cancelled";
  price: number;
  payment: "paid" | "deposit_paid" | "refunded" | "unpaid";
  waiver: boolean;
  order: boolean;
  createdAt: Date;
  /** When the seat was sold, which is when the booking row was written. */
  bookedAt: Date;
};

export type HistorySeat = typeof bookings.$inferSelect;
type SailedTrip = Pick<typeof tripsWithDeleted.$inferSelect, "id" | "startsAt" | "plannedDives">;
type Template = NonNullable<Awaited<ReturnType<typeof getCurrentWaiverTemplate>>>;

/** Only last week's boarded deposit seats still owe, so Owed reads a few seats. */
const HISTORY_BALANCE_CHASE_DAYS = 7;

/** What booking `k` paid: boarders paid at the dock, but last week's deposit seats; no-shows keep their plan. */
function historyPayment(
  k: number,
  seat: { cancelled: boolean; noShow: boolean; daysAgo: number },
): "paid" | "deposit_paid" | "refunded" | "unpaid" {
  if (seat.cancelled) return "refunded";
  const asked = k % 13 === 0 ? "unpaid" : k % 5 === 0 ? "deposit_paid" : "paid";
  if (seat.noShow) return asked;
  return asked === "deposit_paid" && seat.daysAgo <= HISTORY_BALANCE_CHASE_DAYS
    ? "deposit_paid"
    : "paid";
}

// Deterministic per-booking plan. `k` is a global booking index; every "is
// this one a no-show / a deposit / missing its waiver" decision is a fixed
// function of it, so the whole back-fill is reproducible byte for byte.
export function planHistorySeats(
  shopId: string,
  histTrips: readonly SailedTrip[],
  tripPlan: readonly { daysAgo: number; capacity: number; booked: number; priceCents: number }[],
  pool: readonly string[],
): HistorySeatPlan[] {
  const plans: HistorySeatPlan[] = [];
  let k = 0;
  histTrips.forEach((trip, tripIndex) => {
    const plan = tripPlan[tripIndex];
    if (!plan) return;
    const booked = Math.min(plan.booked, plan.capacity, pool.length);
    const start = (tripIndex * 3) % pool.length;
    for (let seat = 0; seat < booked; seat++) {
      const personId = pool[(start + seat) % pool.length];
      if (!personId) continue;
      const cancelled = k % 23 === 7;
      const noShow = !cancelled && k % 17 === 5;
      const status = cancelled ? "cancelled" : noShow ? "no_show" : "dived";
      const payment = historyPayment(k, { cancelled, noShow, daysAgo: plan.daysAgo });
      plans.push({
        shopId,
        tripId: trip.id,
        personId,
        status,
        price: plan.priceCents,
        payment,
        // Boarders hold a signed release (readiness gates `boarded`); missing waivers stay on no-shows.
        waiver: status === "dived" ? true : !cancelled && k % 9 !== 0,
        order: payment === "paid" || payment === "deposit_paid",
        createdAt: new Date(trip.startsAt.getTime() - (seat + 1) * 60 * 1000),
        bookedAt: new Date(
          trip.startsAt.getTime() -
            daysBookedAhead(trip.startsAt, seat) * DAY_MS -
            (seat + 1) * 60 * 1000,
        ),
      });
      k++;
    }
  });
  return plans;
}

export async function bookHistorySeats(
  db: DbExecutor,
  shopId: string,
  plans: readonly HistorySeatPlan[],
): Promise<HistorySeat[]> {
  return db
    .insert(bookings)
    .values(
      plans.map((plan) => ({
        bookedAs: "diver" as const,
        shopId,
        tripId: plan.tripId,
        personId: plan.personId,
        status: plan.status === "dived" ? ("booked" as const) : plan.status,
        createdAt: plan.bookedAt,
      })),
    )
    .returning();
}

// Signed releases for the divers who boarded, on paper at the desk (`withinDeskHours`).
export async function signHistoryReleases(
  db: DbExecutor,
  ctx: {
    shopId: string;
    createdByPersonId: string;
    template: Template;
    plans: readonly HistorySeatPlan[];
    bookingRows: readonly HistorySeat[];
  },
): Promise<void> {
  const { shopId, createdByPersonId, template, plans, bookingRows } = ctx;
  const signedName = await signingNames(db, shopId);
  const waiverRows = plans
    .map((plan, i) => {
      const booking = bookingRows[i];
      if (!booking || !plan.waiver) return null;
      const signedAt = withinDeskHours(new Date(plan.createdAt.getTime() - 12 * 60 * 60 * 1000));
      return {
        shopId,
        bookingId: booking.id,
        personId: plan.personId,
        templateId: template.id,
        templateTitle: template.title,
        templateVersion: template.version,
        templateGeneration: template.materialGeneration,
        templateBody: template.body,
        ...paperRelease(signedAt, createdByPersonId, signedName(plan.personId)),
        createdAt: signedAt,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);
  if (waiverRows.length > 0) await db.insert(waiverRecords).values(waiverRows);
}

/** A seat counted aboard at one checkpoint; dock counts carry `ready`. */
function countedAboardAt(checkpoint: RollCallCheckpoint) {
  return {
    status: "boarded" as const,
    checkpoint,
    readinessStatus: checkpoint === "departure" ? ("ready" as const) : null,
  };
}

// A finished head count per sailed boat, or `roll_call_unfinished` fires forever. A no-show gets one
// `not_boarded`, never a fabricated `boarded`.
export function historyRollCall(
  shopId: string,
  createdByPersonId: string,
  histTrips: readonly SailedTrip[],
  plans: readonly HistorySeatPlan[],
  bookingRows: readonly HistorySeat[],
): SeedRollCallEvidenceInput[] {
  return plans.flatMap((plan, i): SeedRollCallEvidenceInput[] => {
    const booking = bookingRows[i];
    if (!booking || plan.status === "cancelled") return [];
    const trip = histTrips.find((row) => row.id === plan.tripId);
    if (!trip) return [];
    const base = {
      shopId,
      tripId: plan.tripId,
      bookingId: booking.id,
      recordedByPersonId: createdByPersonId,
      source: "live" as const,
    };
    if (plan.status === "no_show") {
      return [
        {
          ...base,
          status: "not_boarded" as const,
          checkpoint: "departure",
          occurredAt: trip.startsAt,
        },
      ];
    }
    // Departure at the dock, then a count surfacing from each dive, spaced so
    // the ordering is stable and every event lands inside the trip's window.
    return rollCallCheckpoints(trip.plannedDives).map((checkpoint, index) => ({
      ...base,
      ...countedAboardAt(checkpoint),
      occurredAt: new Date(trip.startsAt.getTime() + index * 90 * 60 * 1000),
    }));
  });
}

const DEMO_REVIEWS: { rating: number; comment: string }[] = [
  { rating: 5, comment: "Vis was unreal and the crew found us a turtle on the second tank." },
  {
    rating: 5,
    comment: "Calm, unhurried briefing — exactly what I wanted for my first boat dive back.",
  },
  { rating: 4, comment: "Choppy ride out, but the reef more than made up for it." },
  {
    rating: 4,
    comment: "The crew made a busy weekend feel easy, thoughtful, and beautifully organized.",
  },
  // The fifth written review stays unpublished: the "waiting on you" card
  // the staff Reviews page exists to clear.
  { rating: 5, comment: "A warm, patient crew and a brilliant final drift over the reef." },
  { rating: 4, comment: "Good guide, sensible pace. The rental fins were a size big." },
  { rating: 3, comment: "Nice reef, but we sat at the dock forty minutes before leaving." },
  { rating: 4, comment: "Easy check-in and a full boat that never felt crowded." },
  { rating: 5, comment: "The crew helped me get comfortable with my camera before we dropped in." },
  { rating: 5, comment: "Clear directions at the dock and a lovely slow swim along the reef." },
  { rating: 5, comment: "Great wreck briefing. We knew exactly where to meet our guide." },
  { rating: 5, comment: "Rental gear fit well and everyone made our group feel welcome." },
];

/** Which written review (1-based) stays unpublished. */
const WAITING_COMMENT = 5;

/** Mostly five-star days, with occasional fours and a rare three. */
function bareRating(index: number): number {
  if (index % 29 === 28) return 3;
  return index % 6 === 5 ? 4 : 5;
}

// Reviews from divers who actually sailed: `DEMO_REVIEWS` below.
// The written reviews go on different departures, so the public list reads
// like a shop's history rather than one memorable boat day.
export async function insertHistoryReviews(
  db: DbExecutor,
  shopId: string,
  plans: readonly HistorySeatPlan[],
  bookingRows: readonly HistorySeat[],
): Promise<void> {
  const commentedTrips = new Set<string>();
  let bareRatings = 0;
  const reviewRows = plans
    .map((plan, i) => {
      const booking = bookingRows[i];
      if (!booking || plan.status !== "dived" || i % 4 !== 0) return null;
      const wantsComment =
        commentedTrips.size < DEMO_REVIEWS.length && !commentedTrips.has(booking.tripId);
      if (wantsComment) commentedTrips.add(booking.tripId);
      const written = wantsComment ? DEMO_REVIEWS[commentedTrips.size - 1] : null;
      const comment = written?.comment ?? null;
      const isPublished = comment === null || commentedTrips.size !== WAITING_COMMENT;
      const bare = written ? 0 : bareRatings++;
      const rating = written ? written.rating : bareRating(bare);
      const createdAt = new Date(plan.createdAt.getTime() + 6 * 60 * 60 * 1000);
      return {
        shopId,
        bookingId: booking.id,
        tripId: booking.tripId,
        personId: plan.personId,
        rating,
        comment,
        isStandout: Boolean(comment && isPublished && commentedTrips.size <= 4),
        publishedAt: isPublished ? createdAt : null,
        createdAt,
        updatedAt: createdAt,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);
  if (reviewRows.length > 0) await db.insert(tripReviews).values(reviewRows);
}

/** How far ahead a sailed seat was sold (glossary "Booking lead time"), by weekday spread. */
function daysBookedAhead(startsAt: Date, seat: number): number {
  const weekday = utcToWallTime(startsAt, DEMO_SHOP_TIMEZONE);
  const isoWeekday =
    ((new Date(Date.UTC(weekday.year, weekday.month - 1, weekday.day)).getUTCDay() + 6) % 7) + 1;
  const spread =
    isoWeekday >= 6
      ? WEEKEND_DAYS_AHEAD
      : isoWeekday === 5
        ? FRIDAY_DAYS_AHEAD
        : MIDWEEK_DAYS_AHEAD;
  return spread[seat % spread.length] ?? 0;
}

const WEEKEND_DAYS_AHEAD = [28, 21, 18, 14, 12, 10, 9, 7, 6, 5, 4, 3] as const;
const FRIDAY_DAYS_AHEAD = [12, 9, 7, 6, 5, 4, 3, 2, 2, 1, 1, 0] as const;
const MIDWEEK_DAYS_AHEAD = [6, 4, 3, 2, 1, 1, 1, 0, 0, 0, 0, 0] as const;

/** Tip history: settled, at checkout, expired; fake Stripe refs. */
export function demoTipRows(
  shopId: string,
  plans: readonly { status: string; createdAt: Date }[],
  bookingRows: readonly { id: string; tripId: string }[],
): SeedTip[] {
  return plans
    .map((plan, i) => {
      const booking = bookingRows[i];
      if (!booking || plan.status !== "dived") return null;
      const createdAt = new Date(plan.createdAt.getTime() + 2 * 60 * 60 * 1000);
      const expiresAt = new Date(createdAt.getTime() + DAY_MS);
      const state: SeedTip["status"] =
        i % 11 === 0 || (i % 7 === 0 && expiresAt <= nowDate())
          ? "expired"
          : i % 7 === 0
            ? "pending"
            : "completed";
      return {
        shopId,
        bookingId: booking.id,
        tripId: booking.tripId,
        status: state,
        stripeAccountId: "acct_demo",
        stripeSessionId: `cs_tip_demo_${shopId}_${i + 1}`,
        checkoutUrl: state === "pending" ? "https://checkout.stripe.com/c/pay/demo-tip" : null,
        currency: "usd" as const,
        amountCents: i % 3 === 0 ? 2_500 : 1_500,
        expiresAt,
        completedAt: state === "completed" ? new Date(createdAt.getTime() + 15 * 60 * 1000) : null,
        createdAt,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);
}

/** Desk arrivals then rail head counts, aligned on plan index. */
export async function writeHistoryTrails(
  db: DbExecutor,
  input: {
    shopId: string;
    createdByPersonId: string;
    rollCallRows: SeedRollCallEvidenceInput[];
    plans: readonly { tripId: string; status: string; createdAt: Date }[];
    bookingRows: readonly ({ id: string } | undefined)[];
  },
): Promise<void> {
  if (input.rollCallRows.length > 0)
    await seedRollCallEvidence(db, input.rollCallRows, { observesPrevious: false });
  await seedArrivals(
    db,
    input.plans.flatMap((plan, i) => {
      const booking = input.bookingRows[i];
      if (!booking || plan.status !== "dived") return [];
      return [
        {
          shopId: input.shopId,
          tripId: plan.tripId,
          bookingId: booking.id,
          recordedByPersonId: input.createdByPersonId,
          // `createdAt` is a minute or so before the boat left, per seat.
          occurredAt: plan.createdAt,
        },
      ];
    }),
  );
}
