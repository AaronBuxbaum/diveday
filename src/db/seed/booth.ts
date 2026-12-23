import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  getViewSelectedFields,
  gt,
  gte,
  inArray,
  isNull,
  lt,
} from "drizzle-orm";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import { levelCardLevel } from "@/db/certifications/card-columns";
import type { DbExecutor } from "@/db/client";
import { paymentEntries } from "@/db/money/payments";
import {
  bookingPaymentEvents,
  bookings,
  cards,
  disruptionRecoveryEvents,
  divePackageEntitlements,
  divePackages,
  includingDeleted,
  includingRemoved,
  interests,
  lostItems,
  orderLineItems,
  orders,
  people,
  peopleWithRemoved,
  tripBlowoutDivers,
  tripBlowouts,
  tripDives,
  tripRequirements,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import {
  busy,
  type Cohort,
  daysSinceLastSaturday,
  firstFree,
  seatsTaken,
  siteAndLens,
  tomorrowsBoat,
} from "./booth-days";
import { seedShopCertified } from "./booth-shop-certified";
import { CAPTAIN_NAME, LEAD_INSTRUCTOR_NAME, OWNER_NAME } from "./cast";
import { at } from "./clock";
import { HISTORY_DIVER_NAMES } from "./history";
import { freeHull } from "./hulls";
import { DEMO_WEEKLY_RUN_TITLE } from "./weekly-run";

/**
 * **What a booth visitor is shown in five minutes**: six facts the demo's
 * features need before they say anything, and
 * nothing beyond them.
 *
 * 1. A regular three dives into a five-dive card, the other two spent on
 *    tomorrow's boat (`seedDiveCard`).
 * 2. A thin 2025, so Reports can say "by this date in 2025"
 *    (`LAST_YEAR_SAILINGS` in `last-year.ts`, sailed by `seedHistory`).
 * 3. Last Saturday's boat, called off for weather, its divers refunded and two
 *    of them moved to this Saturday (`seedWeatherCall`).
 * 4. Two students certified Rescue Diver by the shop, so their recap
 *    carries the card (`seedShopCertified`).
 * 5. A mask left on a recent boat by a diver who is back tomorrow
 *    (`seedLostMask`).
 * 6. The weekly Saturday run full on its next date, with a wait list
 *    (`fillWeeklyRun`, after the run exists).
 *
 * Everyone here is from the history cohort (`HISTORY_DIVER_NAMES`), who carry
 * verified cards and signed releases already, so no seat added here changes
 * a readiness count the other scenarios assert. In the `history` set.
 */

/** The package the regular holds, as `seedPackages` names it. */
const DIVE_CARD_PACKAGE = "Five-dive card";
/** What the crew found in the rinse tank. */
export const LOST_MASK = "Blue mask in a yellow box, left in the rinse tank";
/** Last Saturday's boat, which the weather kept in. */
export const WEATHER_CALLED_TITLE = "Saturday Two-Tank — Molasses & French";
/** Of the weather call's divers, how many rebooked onto the next Saturday. */
export const WEATHER_MOVED = 2;
/** Divers on the weekly run's wait list for its next date. */
export const WEEKLY_RUN_WAITING = 2;

const WEATHER_PRICE_CENTS = 13_000;
const WEATHER_LEAD_DAYS = [14, 10, 9, 6, 4, 3];

export async function seedBoothStories(db: DbExecutor, shopId: string): Promise<void> {
  const cast = await castIds(db, shopId);
  if (!cast) return;
  const cohort = await historyCohort(db, shopId);
  if (cohort.length === 0) return;
  const used = new Set<string>();
  await seedDiveCard(db, shopId, { cohort, used, ownerId: cast.owner });
  await seedLostMask(db, shopId, { cohort, used, captainId: cast.captain });
  await seedWeatherCall(db, shopId, { cohort, used, ownerId: cast.owner });
  await seedShopCertified(db, shopId, { cohort, used, instructorId: cast.instructor });
}

async function castIds(
  db: DbExecutor,
  shopId: string,
): Promise<{ owner: string; captain: string; instructor: string } | null> {
  const rows = await db
    .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        inArray(peopleWithRemoved.fullName, [OWNER_NAME, CAPTAIN_NAME, LEAD_INSTRUCTOR_NAME]),
      ),
    );
  const id = (name: string) => rows.find((row) => row.fullName === name)?.id;
  const owner = id(OWNER_NAME);
  const captain = id(CAPTAIN_NAME);
  const instructor = id(LEAD_INSTRUCTOR_NAME);
  return owner && captain && instructor ? { owner, captain, instructor } : null;
}

/** The history cohort with their verified level, in the cohort's own order. */
async function historyCohort(db: DbExecutor, shopId: string): Promise<Cohort> {
  const rows = await db
    .select({ id: people.id, fullName: people.fullName, level: levelCardLevel })
    .from(people)
    .innerJoin(
      cards,
      and(
        eq(cards.personId, people.id),
        eq(cards.kind, "level"),
        eq(cards.status, "verified"),
        isNull(cards.deletedAt),
      ),
    )
    .where(and(eq(people.shopId, shopId), inArray(people.fullName, [...HISTORY_DIVER_NAMES])));
  return HISTORY_DIVER_NAMES.flatMap((name) => {
    const row = rows.find((candidate) => candidate.fullName === name);
    return row ? [row] : [];
  });
}

/**
 * **"3 of 5 dives left"**: the cohort's most regular diver bought a five-dive
 * card at the counter five weeks ago, and tomorrow's two-tank boat spent two
 * of it, the way `bookSpot` spends a card (one dive per tank, the seat paid
 * at nothing). Bought before this month, so the month's money is untouched.
 */
async function seedDiveCard(
  db: DbExecutor,
  shopId: string,
  ctx: { cohort: Cohort; used: Set<string>; ownerId: string },
): Promise<void> {
  const [card] = await db
    .select()
    .from(divePackages)
    .where(
      and(
        eq(divePackages.shopId, shopId),
        eq(divePackages.name, DIVE_CARD_PACKAGE),
        isNull(divePackages.deletedAt),
      ),
    );
  const boat = await tomorrowsBoat(db, shopId);
  if (!card || !boat) return;
  // The regular: most boats sailed with the shop, ties by name.
  const sailed = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        // Seen at the desk on a boat that has sailed: the history plans that dived.
        seatCheckedIn,
        lt(tripsWithDeleted.startsAt, nowDate()),
        inArray(
          bookings.personId,
          ctx.cohort.map((diver) => diver.id),
        ),
      ),
    );
  const tally = new Map<string, number>();
  for (const row of sailed) tally.set(row.personId, (tally.get(row.personId) ?? 0) + 1);
  const byVisits = [...ctx.cohort].sort(
    (a, b) =>
      (tally.get(b.id) ?? 0) - (tally.get(a.id) ?? 0) || a.fullName.localeCompare(b.fullName),
  );
  const regular = await firstFree(db, {
    shopId,
    candidates: byVisits,
    used: ctx.used,
    window: boat,
  });
  if (!regular) return;

  const boughtAt = at(-35, 11, 40);
  const [order] = await db
    .insert(orders)
    .values({
      shopId,
      personId: regular.id,
      createdByPersonId: ctx.ownerId,
      status: "paid",
      source: "staff",
      collection: "card_machine",
      currency: "usd",
      totalCents: card.priceCents,
      amountPaidCents: card.priceCents,
      description: card.name,
      finalizedAt: boughtAt,
      paidAt: boughtAt,
      createdAt: boughtAt,
      updatedAt: boughtAt,
    })
    .returning({ id: orders.id });
  if (!order) throw new Error("seed: the dive card order was not written");
  await db.insert(orderLineItems).values({
    shopId,
    orderId: order.id,
    packageId: card.id,
    kind: "dive_package",
    description: card.name,
    quantity: 1,
    unitAmountCents: card.priceCents,
    createdAt: boughtAt,
  });
  const dives = await db
    .insert(divePackageEntitlements)
    .values(
      Array.from({ length: card.diveCount }, () => ({
        shopId,
        packageId: card.id,
        personId: regular.id,
        orderId: order.id,
        createdAt: boughtAt,
      })),
    )
    .returning({ id: divePackageEntitlements.id });

  const bookedAt = at(-3, 15, 10);
  const [seat] = await db
    .insert(bookings)
    .values({
      bookedAs: "diver",
      shopId,
      tripId: boat.id,
      personId: regular.id,
      status: "booked",
      createdAt: bookedAt,
    })
    .returning({ id: bookings.id });
  if (!seat) throw new Error("seed: the dive card seat was not written");
  const spent = dives.slice(0, boat.plannedDives).map((dive) => dive.id);
  await db
    .update(divePackageEntitlements)
    .set({ bookingId: seat.id, consumedAt: bookedAt })
    .where(inArray(divePackageEntitlements.id, spent));
  await db.insert(bookingPaymentEvents).values(
    paymentEntries({
      shopId,
      bookingId: seat.id,
      status: "paid",
      amountCents: 0,
      currency: "usd",
      provider: "dive_package",
      providerRef: spent[0] ?? null,
      createdAt: bookedAt,
      updatedAt: bookedAt,
    }),
  );
}

/**
 * **A mask in the rinse tank**: the newest boat back from the history cohort
 * left one, its owner is back on tomorrow's boat, and the arrival desk will
 * hand it over. Open, tied to the seat, written by the captain as she
 * hosed down.
 */
async function seedLostMask(
  db: DbExecutor,
  shopId: string,
  ctx: { cohort: Cohort; used: Set<string>; captainId: string },
): Promise<void> {
  const boat = await tomorrowsBoat(db, shopId);
  if (!boat) return;
  const recent = await db
    .select({
      trip: getViewSelectedFields(trips),
      bookingId: bookings.id,
      personId: bookings.personId,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        seatCheckedIn,
        isNull(trips.courseId),
        lt(trips.endsAt, nowDate()),
        inArray(
          bookings.personId,
          ctx.cohort.map((diver) => diver.id),
        ),
      ),
    )
    .orderBy(
      desc(trips.startsAt),
      asc(bookings.createdAt),
      asc(peopleWithRemoved.fullName),
      asc(bookings.id),
    )
    .limit(40);
  for (const row of recent) {
    const diver = ctx.cohort.find((candidate) => candidate.id === row.personId);
    if (!diver || ctx.used.has(diver.id)) continue;
    if (await busy(db, shopId, diver.id, boat)) continue;
    ctx.used.add(diver.id);
    const foundAt = new Date(row.trip.endsAt.getTime() + 25 * 60_000);
    await db.insert(lostItems).values({
      shopId,
      tripId: row.trip.id,
      bookingId: row.bookingId,
      personId: diver.id,
      description: LOST_MASK,
      status: "open",
      recordedByPersonId: ctx.captainId,
      createdAt: foundAt,
      updatedAt: foundAt,
    });
    // Rebooked at the desk on the way out, for tomorrow.
    const bookedAt = new Date(foundAt.getTime() + 10 * 60_000);
    const [seat] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId,
        tripId: boat.id,
        personId: diver.id,
        status: "booked",
        createdAt: bookedAt,
      })
      .returning({ id: bookings.id });
    if (!seat) throw new Error("seed: the mask owner's seat was not written");
    await db.insert(bookingPaymentEvents).values(
      paymentEntries({
        shopId,
        bookingId: seat.id,
        status: "paid",
        amountCents: boat.priceCents ?? 0,
        currency: "usd",
        createdAt: bookedAt,
        updatedAt: bookedAt,
      }),
    );
    return;
  }
}

/**
 * **Last Saturday, called off for weather.** The owner made the call at 5:15
 * the evening before, every diver was told and refunded in full, and two of
 * them booked the next Saturday inside the hour (`fillWeeklyRun` seats them).
 * Reports reads it as the month's weather line.
 */
async function seedWeatherCall(
  db: DbExecutor,
  shopId: string,
  ctx: { cohort: Cohort; used: Set<string>; ownerId: string },
): Promise<void> {
  const back = daysSinceLastSaturday(nowDate());
  const window = { startsAt: at(-back, 8, 0), endsAt: at(-back, 12, 0) };
  const calledAt = at(-back - 1, 17, 15);
  const { diveSiteId: weatherSiteId, lensId: weatherLensId } = await siteAndLens(
    db,
    shopId,
    "Molasses Reef",
    "Easygoing reef",
  );
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId,
      title: WEATHER_CALLED_TITLE,
      description: "Two shallow reefs on the outer line, back by noon.",
      ...window,
      capacity: 12,
      plannedDives: 2,
      priceCents: WEATHER_PRICE_CENTS,
      boatId: await freeHull(db, shopId, window),
      lensId: weatherLensId,
      status: "cancelled",
      cancelledAt: calledAt,
      createdAt: at(-back - 30, 10, 0),
    })
    .returning();
  if (!trip) throw new Error("seed: the weather-called Saturday was not written");
  await db.insert(tripDives).values([
    { tripId: trip.id, diveNumber: 1, title: "Molasses Reef", diveSiteId: weatherSiteId },
    { tripId: trip.id, diveNumber: 2, title: "French Reef", diveSiteId: null },
  ]);
  await db.insert(tripRequirements).values({
    tripId: trip.id,
    shopId,
    requiresWaiver: true,
    minimumCertificationLevel: "open_water",
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: false,
  });
  const [blowout] = await db
    .insert(tripBlowouts)
    .values({
      shopId,
      tripId: trip.id,
      calledByPersonId: ctx.ownerId,
      calledAt,
      cause: "weather",
      createdAt: calledAt,
    })
    .returning({ id: tripBlowouts.id });
  if (!blowout) throw new Error("seed: the weather call was not written");

  // From the back of the cohort, so the boats of the last few weeks keep
  // their regulars to themselves; and none who booked again within the month
  // after the call, so "moved to another date" counts the two this story
  // moves and no one else (`weatherCallsInWindow`).
  const rebooked = new Set(
    (
      await db
        .select({ personId: bookings.personId })
        .from(bookings)
        .where(
          and(
            eq(bookings.shopId, shopId),
            seatNotCancelled,
            gte(bookings.createdAt, calledAt),
            lt(bookings.createdAt, new Date(calledAt.getTime() + 30 * DAY_MS)),
          ),
        )
    ).map((row) => row.personId),
  );
  const candidates = [...ctx.cohort].reverse().filter((diver) => !rebooked.has(diver.id));
  for (const [seat, lead] of WEATHER_LEAD_DAYS.entries()) {
    const diver = await firstFree(db, { shopId, candidates, used: ctx.used, window });
    if (!diver) break;
    const bookedAt = new Date(window.startsAt.getTime() - lead * DAY_MS - (seat + 1) * 9 * 60_000);
    const refundedAt = new Date(calledAt.getTime() + (seat + 3) * 60_000);
    const [booking] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId,
        tripId: trip.id,
        personId: diver.id,
        status: "cancelled",
        createdAt: bookedAt,
      })
      .returning({ id: bookings.id });
    if (!booking) continue;
    const paid = { shopId, bookingId: booking.id, currency: "usd" as const, createdAt: bookedAt };
    await db.insert(bookingPaymentEvents).values(
      paymentEntries([
        { ...paid, status: "paid", amountCents: WEATHER_PRICE_CENTS, updatedAt: bookedAt },
        { ...paid, status: "refunded", amountCents: 0, updatedAt: refundedAt },
      ]),
    );
    const [canceledDiver] = await db
      .insert(tripBlowoutDivers)
      .values({
        shopId,
        blowoutId: blowout.id,
        bookingId: booking.id,
        personId: diver.id,
        messageStatus: "sent",
        notifiedAt: new Date(calledAt.getTime() + 2 * 60_000),
        createdAt: calledAt,
      })
      .returning({ id: tripBlowoutDivers.id });
    if (canceledDiver)
      await db.insert(disruptionRecoveryEvents).values({
        id: randomUUID(),
        shopId,
        blowoutDiverId: canceledDiver.id,
        actorPersonId: ctx.ownerId,
        outcome: "contacted",
        recordedAt: calledAt,
      });
  }
}

/**
 * **The weekly run, full on its next date**: the two divers the weather moved
 * first, then regulars booked through the week, and two more waiting for a
 * seat. Late, after `seedWeeklyRun` has written the run.
 */
export async function fillWeeklyRun(db: DbExecutor, shopId: string): Promise<void> {
  const now = nowDate();
  const [run] = await db
    .select()
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.title, DEMO_WEEKLY_RUN_TITLE),
        eq(trips.status, "scheduled"),
        gt(trips.startsAt, now),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(1);
  if (!run) return;
  const cohort = await historyCohort(db, shopId);
  const used = new Set<string>(
    (
      await db
        .select({ personId: bookings.personId })
        .from(bookings)
        .where(and(eq(bookings.tripId, run.id), seatNotCancelled))
    ).map((row) => row.personId),
  );

  const moved = await db
    .select({
      blowoutDiverId: tripBlowoutDivers.id,
      personId: tripBlowoutDivers.personId,
      calledAt: tripBlowouts.calledAt,
    })
    .from(tripBlowoutDivers)
    .innerJoin(tripBlowouts, eq(tripBlowouts.id, tripBlowoutDivers.blowoutId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, tripBlowouts.tripId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripBlowoutDivers.personId),
    )
    .where(and(eq(tripBlowouts.shopId, shopId), eq(tripsWithDeleted.title, WEATHER_CALLED_TITLE)))
    .orderBy(asc(peopleWithRemoved.fullName), asc(tripBlowoutDivers.id));
  if (moved.length > 0) {
    // What the call offered them: the next Saturday.
    await db
      .update(tripBlowoutDivers)
      .set({ offeredTripIds: [run.id] })
      .where(
        inArray(
          tripBlowoutDivers.id,
          moved.map((row) => row.blowoutDiverId),
        ),
      );
  }

  const seat = async (personId: string, bookedAt: Date) => {
    const [booking] = await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId,
        tripId: run.id,
        personId,
        status: "booked",
        createdAt: bookedAt,
      })
      .returning({ id: bookings.id });
    if (!booking) return;
    used.add(personId);
    await db.insert(bookingPaymentEvents).values(
      paymentEntries({
        shopId,
        bookingId: booking.id,
        status: "paid",
        amountCents: run.priceCents ?? 0,
        currency: "usd",
        createdAt: bookedAt,
        updatedAt: bookedAt,
      }),
    );
  };

  for (const [index, row] of moved.slice(0, WEATHER_MOVED).entries()) {
    if (used.has(row.personId) || (await busy(db, shopId, row.personId, run))) continue;
    await seat(row.personId, new Date(row.calledAt.getTime() + (35 + index * 20) * 60_000));
  }
  const exclude = moved.map((row) => row.personId);
  const pool = cohort.filter((diver) => !exclude.includes(diver.id));
  let open = run.capacity - (await seatsTaken(db, run.id));
  let order = 0;
  while (open > 0) {
    const diver = await firstFree(db, { shopId, candidates: pool, used, window: run });
    if (!diver) break;
    // A Saturday sells through the week before it, never ahead of the clock.
    const ahead = Math.max(1, 9 - order * 1.5);
    const bookedAt = new Date(
      Math.min(run.startsAt.getTime() - ahead * DAY_MS, now.getTime() - (order + 1) * 47 * 60_000),
    );
    await seat(diver.id, bookedAt);
    open -= 1;
    order += 1;
  }
  const waiting: NonNullable<Awaited<ReturnType<typeof firstFree>>>[] = [];
  for (let index = 0; index < WEEKLY_RUN_WAITING; index += 1) {
    const diver = await firstFree(db, { shopId, candidates: pool, used, window: run });
    if (diver) waiting.push(diver);
  }
  if (waiting.length > 0) {
    await db.insert(interests).values(
      waiting.map((diver, index) => ({
        shopId,
        scope: "departure" as const,
        askedBy: "diver" as const,
        tripId: run.id,
        personId: diver.id,
        // The second is a pair: a diver and the buddy they dive with.
        partySize: index === 1 ? 2 : 1,
        askedAt: new Date(now.getTime() - (20 - index * 14) * 60 * 60_000),
      })),
    );
  }
}
