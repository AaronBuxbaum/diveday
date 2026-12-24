import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { type PaymentEntrySeed, paymentEntries } from "@/db/money/payments";
import { recordSeedTips, type SeedTip } from "@/db/money/tips";
import {
  boats,
  bookingPaymentEvents,
  bookings,
  cards,
  diveSites,
  includingRemoved,
  orderLineItems,
  orders,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  tripDives,
  tripLenses,
  tripRequirements,
  tripReviews,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { type SeedRollCallEvidenceInput, seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import { type RollCallCheckpoint, rollCallCheckpoints } from "@/lib/boarding/manifests";
import { demoEmail } from "@/lib/messages/simulator-email";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { seedArrivals } from "./arrivals";
import { CAPTAIN_NAME } from "./cast";
import { at, DEMO_SHOP_TIMEZONE, nextCreatedAt, withinDeskHours } from "./clock";
import { LAST_YEAR_SAILINGS } from "./last-year";
import { paperRelease, signingNames } from "./paper-release";
import { RECENT_SAILINGS } from "./recent-sailings";
import { reviewedBy } from "./review";

/** Monroe County sales tax (6% + 1.5%) on seeded history, so "Tax collected" is real; `shops.tax_enabled` stays off (`e2e/tax.spec.ts`). */
const DEMO_SALES_TAX_RATE = 0.075;

/** What was collected on top of a net figure, to the cent. */
export function salesTaxCents(netCents: number): number {
  return Math.round(netCents * DEMO_SALES_TAX_RATE);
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

/** History-only divers, disjoint from the upcoming roster; other scenarios read regulars by these names. */
export const HISTORY_DIVER_NAMES: readonly string[] = [
  "Grace Halloran",
  "Bjorn Aasen",
  "Marisol Vega",
  "Kenji Watanabe",
  "Priscilla Adeyemi",
  "Lars Petersen",
  "Yara Halabi",
  "Emmet O'Brien",
  "Sofia Marchetti",
  "Dominic Rossi",
  "Aisha Bello",
  "Henrik Nilsson",
  "Camila Rojas",
  "Tobias Berg",
  "Noor Rahman",
  "Diego Ferreira",
  // A longer trailing history — nine months of churn, not three weeks —
  // so the reporting page's older months have real regulars behind them
  // too, not just the same sixteen names on repeat.
  "Wendell Frost",
  "Marguerite Dupont",
  "Osric Bailey",
  "Anjali Krishnan",
  "Fabrizio Colombo",
  "Ottilie Falk",
  "Emeka Nnamdi",
  "Perla Jimenez",
  "Ragnar Solheim",
  "Ismene Kostas",
  "Baldur Magnusson",
  "Cosima Weber",
  "Talia Rosen",
  "Ferdinand Braun",
  "Winnie Achebe",
  "Radoslav Petrov",
  "Elowen Pascoe",
  "Anzu Yamamoto",
  "Corvin Albrecht",
  "Nkechi Eze",
  "Salome Girard",
  "Torvald Eide",
  "Beatrix Salazar",
  "Jamal Farouk",
  "Wilhelmina Kruger",
  "Ottone Ricci",
  "Marisela Ponce",
  "Callan Doherty",
  "Yolanda Marin",
  "Quintus Herrera",
  "Ines Beaumont",
  "Dashiell Moon",
];

/** A seat counted aboard at one checkpoint; dock counts carry `ready`. */
function countedAboardAt(checkpoint: RollCallCheckpoint) {
  return {
    status: "boarded" as const,
    checkpoint,
    readinessStatus: checkpoint === "departure" ? ("ready" as const) : null,
  };
}

async function insertSeatPayments(db: DbExecutor, payments: readonly PaymentEntrySeed[]) {
  if (payments.length === 0) return;
  const invoiceIds = payments.flatMap(({ providerRef }) => providerRef ?? []);
  const paidOrders = await db
    .select({ id: orders.id, stripeInvoiceId: orders.stripeInvoiceId })
    .from(orders)
    .where(inArray(orders.stripeInvoiceId, invoiceIds));
  const orderIdByInvoice = new Map(paidOrders.map((order) => [order.stripeInvoiceId, order.id]));
  const entries = payments.map((payment) => {
    const orderId = orderIdByInvoice.get(payment.providerRef ?? "");
    return { ...payment, receiptSource: orderId ? { orderId } : undefined };
  });
  await db.insert(bookingPaymentEvents).values(paymentEntries(entries));
}

/**
 * A trailing quarter of sailed trips with payments, waivers and invoices, derived from a counter (never clock or
 * randomness) so the frozen-clock e2e fleet renders identical history. Today's board is untouched.
 */
// length-ok: over the limit when the rule was set
export async function seedHistory(
  db: DbExecutor,
  shopId: string,
  createdByPersonId: string,
): Promise<void> {
  const template = await getCurrentWaiverTemplate(db, shopId);
  if (!template) throw new Error("seed: waiver template missing before history back-fill");

  // History-only divers: a signed waiver carries forward (20260721-waiver-sign-once) and would clear today's gate.
  const historicalDivers = HISTORY_DIVER_NAMES;
  const histPeople = await db
    .insert(peopleWithRemoved)
    .values(
      historicalDivers.map((fullName, i) => ({
        shopId,
        fullName,
        email: demoEmail(fullName),
        phone: `+130555502${String(i + 20).padStart(2, "0")}`,
        createdAt: nextCreatedAt(),
      })),
    )
    .returning();
  await db
    .insert(personRoles)
    .values(histPeople.map((person) => ({ personId: person.id, role: "diver" as const })));
  await insertHistoryCards(db, shopId, histPeople, createdByPersonId);

  // The bookable pool is exactly the history-only cohort (see above): large
  // enough that a wrapping slice fills even a 12-seat boat with distinct divers,
  // and never a diver who also sits on an upcoming trip.
  const pool = histPeople.map((person) => person.id);

  // A thin year before, so Reports has a last year to compare with
  // (src/db/seed/last-year.ts).
  const tripPlan = [...RECENT_SAILINGS, ...LAST_YEAR_SAILINGS];

  const histTrips = await seedSailedTrips(db, shopId, tripPlan);

  await equipHistoryBoats(db, shopId, histTrips);

  // Deterministic per-booking plan. `k` is a global booking index; every "is
  // this one a no-show / a deposit / missing its waiver" decision is a fixed
  // function of it, so the whole back-fill is reproducible byte for byte.
  type BookingPlan = {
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
  const plans: BookingPlan[] = [];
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

  const bookingRows = await db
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

  const depositCents = (price: number) => Math.round((price * 0.3) / 100) * 100;

  /** The back-fill's invoices, decided up front so payment `providerRef` and tax agree; keyed by plan index. */
  const invoices = new Map<
    number,
    { stripeInvoiceId: string; netCents: number; taxCents: number; kind: "deposit" | "trip_fee" }
  >();
  let invoiceSeq = 0;
  plans.forEach((plan, i) => {
    if (!bookingRows[i] || !plan.order) return;
    const isDeposit = plan.payment === "deposit_paid";
    const netCents = isDeposit ? depositCents(plan.price) : plan.price;
    invoiceSeq++;
    invoices.set(i, {
      // Fabricated, the same convention the tips below use — the demo never
      // connects an account, which is why the order page disables
      // Refresh/Void/Refund on a demo shop (orders/[id]/page).
      stripeInvoiceId: `in_demo_${shopId}_${invoiceSeq}`,
      netCents,
      taxCents: salesTaxCents(netCents),
      kind: isDeposit ? "deposit" : "trip_fee",
    });
  });

  // Payments: what actually came in. Unpaid leaves no row (an absent row reads
  // as unpaid, exactly as in production); a refund records the reversal.
  const payments = plans
    .map((plan, i) => {
      const booking = bookingRows[i];
      if (!booking || plan.payment === "unpaid") return null;
      const net =
        plan.payment === "refunded"
          ? 0
          : plan.payment === "deposit_paid"
            ? depositCents(plan.price)
            : plan.price;
      // A refund leaves nothing held, so there is no tax on it either.
      const invoice = net > 0 ? invoices.get(i) : undefined;
      return {
        shopId,
        bookingId: booking.id,
        status: plan.payment,
        // The collected total, tax on top (`tax_behavior: "exclusive"`, src/lib/money/payments/invoicing.ts).
        amountCents: net + (invoice?.taxCents ?? 0),
        currency: "usd" as const,
        provider: "stripe",
        // `providerRef` links payment to invoice, which `monthlyReport` needs to report tax.
        providerRef: invoice?.stripeInvoiceId ?? null,
        updatedAt: plan.createdAt,
        createdAt: plan.createdAt,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  // Signed releases for the divers who boarded, on paper at the desk (`withinDeskHours`).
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

  // A finished head count per sailed boat, or `roll_call_unfinished` fires forever. A no-show gets one
  // `not_boarded`, never a fabricated `boarded`.
  const rollCallRows = plans.flatMap((plan, i): SeedRollCallEvidenceInput[] => {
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
  await writeHistoryTrails(db, { shopId, createdByPersonId, rollCallRows, plans, bookingRows });

  // Paid invoices, so a diver's profile shows a real billing history — and, via
  // the `providerRef` written on their payment rows above, so the monthly
  // report has some tax to report.
  const orderRows: Array<{
    booking: { id: string; personId: string };
    invoice: { stripeInvoiceId: string; netCents: number; taxCents: number };
    kind: "deposit" | "trip_fee";
    title: string;
    date: Date;
  }> = [];
  plans.forEach((plan, i) => {
    const booking = bookingRows[i];
    const invoice = invoices.get(i);
    if (!booking || !invoice) return;
    orderRows.push({
      booking: { id: booking.id, personId: plan.personId },
      invoice,
      kind: invoice.kind,
      title: invoice.kind === "deposit" ? "Trip deposit" : "Two-tank charter",
      date: plan.createdAt,
    });
  });
  if (orderRows.length > 0) {
    const insertedOrders = await db
      .insert(orders)
      .values(
        orderRows.map((row, index) => ({
          shopId,
          bookingId: row.booking.id,
          personId: row.booking.personId,
          createdByPersonId,
          status: "paid" as const,
          currency: "usd" as const,
          // Tax on top of the listed price (`tax_behavior: "exclusive"`), as `monthlyReport` assumes.
          totalCents: row.invoice.netCents + row.invoice.taxCents,
          amountPaidCents: row.invoice.netCents + row.invoice.taxCents,
          taxCents: row.invoice.taxCents,
          description: row.title,
          stripeAccountId: "acct_demo",
          stripeCustomerId: `cus_demo_${shopId}_${index + 1}`,
          stripeInvoiceId: row.invoice.stripeInvoiceId,
          finalizedAt: row.date,
          paidAt: row.date,
          createdAt: row.date,
          updatedAt: row.date,
        })),
      )
      .returning();
    await db.insert(orderLineItems).values(
      insertedOrders.map((order, i) => {
        const source = orderRows[i];
        return {
          shopId,
          orderId: order.id,
          kind: source?.kind ?? ("trip_fee" as const),
          description: source?.title ?? "Charter",
          quantity: 1,
          // The line is what was sold, before tax.
          unitAmountCents: source?.invoice.netCents ?? order.totalCents,
        };
      }),
    );
  }
  await insertSeatPayments(db, payments);

  await recordSeedTips(db, demoTipRows(shopId, plans, bookingRows));

  // Reviews from divers who actually sailed: `DEMO_REVIEWS` below.
  // The written reviews go on different departures, so the public list reads
  // like a shop's history rather than one memorable boat day.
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
        isPublished,
        publishedAt: isPublished ? createdAt : null,
        createdAt,
        updatedAt: createdAt,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);
  if (reviewRows.length > 0) await db.insert(tripReviews).values(reviewRows);
}

/** Sailed departures and their dives, one per planned dive at the title's site. */
async function seedSailedTrips(
  db: DbExecutor,
  shopId: string,
  tripPlan: readonly {
    title: string;
    daysAgo: number;
    hour: number;
    capacity: number;
    priceCents: number;
  }[],
) {
  const where = await sailedTripPlaces(db, shopId);
  const histTrips = await db
    .insert(tripsWithDeleted)
    .values(
      tripPlan.map((plan) => ({
        shopId,
        title: plan.title,
        description: "Sailed. Kept in the log for the shop's monthly numbers.",
        startsAt: at(-plan.daysAgo, plan.hour),
        endsAt: at(-plan.daysAgo, plan.hour + 4),
        capacity: plan.capacity,
        priceCents: plan.priceCents,
        boatId: where(plan.title).boatId,
        lensId: where(plan.title).lensId,
      })),
    )
    .returning();
  await db.insert(tripDives).values(
    histTrips.flatMap((trip, index) =>
      Array.from({ length: trip.plannedDives }, (_, dive) => ({
        tripId: trip.id,
        diveNumber: dive + 1,
        diveSiteId: where(tripPlan[index]?.title ?? "").diveSiteId,
      })),
    ),
  );
  return histTrips;
}

/** Gates and crew for every history boat: captain and divemaster, one boat a day, inserted directly (no crew notices). */
async function equipHistoryBoats(
  db: DbExecutor,
  shopId: string,
  histTrips: readonly { id: string }[],
): Promise<void> {
  // Requirements, or history manifests show "Boarded" beside "Requirements not configured". Reef gates every diver meets.
  await db.insert(tripRequirements).values(
    histTrips.map((trip) => ({
      tripId: trip.id,
      shopId,
      requiresWaiver: true,
      minimumCertificationLevel: "open_water" as const,
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    })),
  );
  const crewRoles = await db
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, personRoles.personId))
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        inArray(personRoles.role, ["captain", "divemaster"]),
        or(ne(personRoles.role, "captain"), eq(peopleWithRemoved.fullName, CAPTAIN_NAME)),
      ),
    );
  const historyCrew = (["captain", "divemaster"] as const).flatMap((role) => {
    const holder = crewRoles.find((row) => row.role === role);
    return holder ? [{ personId: holder.personId, tripRole: role }] : [];
  });
  if (historyCrew.length === 0) return;
  await db
    .insert(tripAssignments)
    .values(
      histTrips.flatMap((trip) =>
        historyCrew.map((member) => ({ shopId: shopId, tripId: trip.id, ...member })),
      ),
    );
}

/** A sailed departure's site, hull and kind, read off its title. */
export function sailedTripShape(title: string): { site: string; kind: string; hull: string } {
  const [kindWords = "", places = ""] = title.split(" — ");
  const firstPlace = places.split(" & ")[0] ?? "";
  const site = SITE_BY_PLACE.find(([word]) => firstPlace.startsWith(word))?.[1] ?? "Molasses Reef";
  const kind = kindWords.startsWith("Night Dive")
    ? "After dark"
    : kindWords.startsWith("Wreck Trip")
      ? "Wrecks"
      : kindWords.startsWith("Reef Refresh")
        ? "First time back in a while"
        : "Easygoing reef";
  return { site, kind, hull: kind === "Wrecks" ? "Mantis II" : "Mantis I" };
}

/** The shop's own site for each place a sailed day's title names. */
const SITE_BY_PLACE: readonly (readonly [string, string])[] = [
  ["Molasses", "Molasses Reef"],
  ["French", "French Reef"],
  ["Pickles", "Pickles Reef"],
  ["Benwood", "Benwood Wreck"],
  // Elbow Reef is where the City of Washington lies.
  ["Elbow", "City of Washington"],
  ["City of Washington", "City of Washington"],
  ["Christ", "Christ of the Abyss"],
];

/** The shop's hulls, sites and kinds by name, as columns for a sailed departure. */
async function sailedTripPlaces(
  db: DbExecutor,
  shopId: string,
): Promise<
  (title: string) => { boatId: string | null; diveSiteId: string | null; lensId: string | null }
> {
  const [hulls, sites, lenses] = [
    await db.select({ id: boats.id, name: boats.name }).from(boats).where(eq(boats.shopId, shopId)),
    // Shallow sites only; a deep wreck in a title shows its refusal (`history.test.ts`).
    await db
      .select({ id: diveSites.id, name: diveSites.name })
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt))),
    await db
      .select({ id: tripLenses.id, name: tripLenses.name })
      .from(tripLenses)
      .where(and(eq(tripLenses.shopId, shopId), isNull(tripLenses.deletedAt))),
  ];
  const idOf = (rows: { id: string; name: string }[], name: string) =>
    rows.find((row) => row.name === name)?.id ?? null;
  return (title) => {
    const shape = sailedTripShape(title);
    return {
      boatId: idOf(hulls, shape.hull),
      diveSiteId: idOf(sites, shape.site),
      lensId: idOf(lenses, shape.kind),
    };
  };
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
function demoTipRows(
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

/** One verified level card for each of the history cohort, reviewed by the seed's staffer. */
async function insertHistoryCards(
  db: DbExecutor,
  shopId: string,
  histPeople: readonly { id: string }[],
  createdByPersonId: string,
) {
  await db.insert(cards).values(
    histPeople.map((person, i) => ({
      kind: "level" as const,
      shopId,
      personId: person.id,
      agency: i % 2 === 0 ? ("padi" as const) : ("ssi" as const),
      level: i % 3 === 0 ? ("advanced_open_water" as const) : ("open_water" as const),
      identifier: `HIST-${String(i + 1).padStart(4, "0")}`,
      status: "verified" as const,
      ...reviewedBy(createdByPersonId),
    })),
  );
}

/** Desk arrivals then rail head counts, aligned on plan index. */
async function writeHistoryTrails(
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
