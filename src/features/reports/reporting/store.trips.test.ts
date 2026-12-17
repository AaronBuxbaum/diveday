import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { paymentEntries } from "@/db/money/payments";
import {
  bookingPaymentEvents,
  bookings,
  importedPaymentHistory,
  type PaymentStatus,
  peopleWithRemoved,
  personRoles,
  shops,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema/index";
import { listStaff, setTripCrew } from "@/db/trips/trips";
import type { Role } from "@/lib/accounts/authz";
import type { ShopCurrency } from "@/lib/money/money";
import { shiftInstantByCalendarDays, shopDayBounds, shopMonthBounds } from "@/lib/time/zoned";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { insertTip } from "@/test/tips";
import { crewCountsByTrip, pagedMonthlyReportTrips } from "./report-trips";
import { type MonthlyReport, summarizeMonth } from "./rules";
import { getMonthlyReport } from "./store";
import { earliestImportedFinancialHistoryDate, earliestReportedTripStart } from "./year";

const ctx = fileScopedShopContext();

type BookingStatus = "booked" | "cancelled" | "no_show";
type TripStatus = "scheduled" | "cancelled";

let seq = 0;

async function makePerson(db: AppDb, shopId: string, name: string): Promise<string> {
  const [row] = await db.insert(peopleWithRemoved).values({ shopId, fullName: name }).returning();
  if (!row) throw new Error("failed to insert person");
  return row.id;
}

async function addImportedFinancialHistory(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    occurredOn: string;
    direction: "payment" | "refund" | "unknown";
    amountCents: number | null;
    currency: ShopCurrency | null;
  },
): Promise<void> {
  seq += 1;
  await db.insert(importedPaymentHistory).values({
    shopId: input.shopId,
    personId: input.personId,
    occurredOn: input.occurredOn,
    direction: input.direction,
    title: `Imported source ${seq}`,
    statusLabel: input.direction === "payment" ? "Settled" : "Refunded",
    amountLabel: input.amountCents === null ? "unknown amount" : `$${input.amountCents / 100}`,
    amountCents: input.amountCents,
    currency: input.currency,
    sourceLabel: "Prior shop",
    dedupeKey: `imported-${seq}`,
    importedAt: new Date("2026-06-01T00:00:00Z"),
  });
}

async function makeTrip(
  db: AppDb,
  shopId: string,
  startsAt: Date,
  capacity: number,
  title = "Trip",
  status: TripStatus = "scheduled",
): Promise<string> {
  const [row] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId,
      title,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000),
      capacity,
      ...(status === "cancelled" ? calledOffColumns() : {}),
    })
    .returning();
  if (!row) throw new Error("failed to insert trip");
  return row.id;
}

async function makeBooking(
  db: AppDb,
  shopId: string,
  tripId: string,
  personId: string,
  status: BookingStatus = "booked",
): Promise<string> {
  const [row] = await db
    .insert(bookings)
    .values({ bookedAs: "diver", shopId, tripId, personId, status })
    .returning();
  if (!row) throw new Error("failed to insert booking");
  return row.id;
}

/** The booking's current payment row — one per booking (paid / deposit_paid / …). */
async function pay(
  db: AppDb,
  shopId: string,
  bookingId: string,
  status: PaymentStatus,
  amountCents: number,
  source: { provider?: string; providerRef?: string } = {},
): Promise<void> {
  await db.insert(bookingPaymentEvents).values(
    paymentEntries({
      shopId,
      bookingId,
      status,
      amountCents,
      currency: "usd",
      provider: source.provider,
      providerRef: source.providerRef,
    }),
  );
}

/**
 * A post-trip tip on one booking. `paid` by default — the only state that is
 * money the shop actually has.
 */
async function makeTip(
  db: AppDb,
  shopId: string,
  bookingId: string,
  amountCents: number,
  status: "pending" | "paid" | "expired" = "paid",
): Promise<void> {
  seq += 1;
  await insertTip(db, {
    shopId,
    bookingId,
    status,
    stripeAccountId: "acct_test",
    stripeSessionId: `cs_tip_${seq}`,
    currency: "usd",
    amountCents,
    completedAt: status === "paid" ? new Date("2026-06-11T00:00:00Z") : null,
  });
}

const JUNE_START = new Date("2026-06-01T00:00:00Z");
const JULY_START = new Date("2026-07-01T00:00:00Z");

describe("getMonthlyReport partner referrals (issue #1285)", () => {
  async function referredBooking(
    db: AppDb,
    shopId: string,
    tripId: string,
    name: string,
    partner: string | null,
    status: BookingStatus = "booked",
  ) {
    const personId = await makePerson(db, shopId, name);
    const [row] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId, tripId, personId, status, referralSource: partner })
      .returning();
    if (!row) throw new Error("failed to insert booking");
    return row.id;
  }

  it("counts referred seats across every partner, and leaves the unattributed out", async () => {
    const { db, shop } = ctx;
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    await referredBooking(db, shop.id, trip, "Referred One", "coral-sands");
    await referredBooking(db, shop.id, trip, "Referred Two", "coral-sands");
    await referredBooking(db, shop.id, trip, "Referred Three", "harbour-house");
    await referredBooking(db, shop.id, trip, "Walked In", null);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.partnerReferredSeats).toBe(3);
    // A slice of the seats figure, never a second number beside it.
    expect(summarizeMonth(report).seatsBooked).toBe(4);
  });

  /**
   * **The slug never leaves this function**. `partnerLinkUrl` writes no
   * row, so there is no list of the
   * partners a shop generated and nothing can tell a hotel's slug from one an
   * anonymous visitor invented by editing the storefront URL and booking a
   * seat. A report that named them would print
   * `call-555-0100-for-cheaper-dives` to an owner as a business fact.
   *
   * Asserted over the whole serialised report rather than over one field: a
   * future field carrying the slug back out would pass a per-field check.
   */
  it("returns no partner slug anywhere in the report", async () => {
    const { db, shop } = ctx;
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    await referredBooking(db, shop.id, trip, "Referred One", "call-555-0100-for-cheaper-dives");

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.partnerReferredSeats).toBe(1);
    expect(JSON.stringify(report)).not.toContain("call-555-0100");
    expect(JSON.stringify(summarizeMonth(report))).not.toContain("call-555-0100");
  });

  it("is zero for the shop that has handed out no partner links", async () => {
    const { db, shop } = ctx;
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    await referredBooking(db, shop.id, trip, "Walked In", null);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.partnerReferredSeats).toBe(0);
  });

  /**
   * The count is not capped, and does not need to be: it is one number
   * whatever a visitor does to the column. The `limit(10)` this replaced
   * bounded how many rows could appear but reserved none of them for a partner
   * the shop knew, so a quiet month with two genuine partners at one booking
   * each was fully displaced by an attacker with two bookings per slug.
   */
  it("counts every referred seat however many distinct slugs there are", async () => {
    const { db, shop } = ctx;
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 40, "Reef");
    for (let index = 0; index < 14; index++) {
      await referredBooking(db, shop.id, trip, `Filler ${index}`, `partner-${index}`);
    }

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.partnerReferredSeats).toBe(14);
  });

  it("excludes a canceled seat, on the same basis as every other figure", async () => {
    const { db, shop } = ctx;
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    await referredBooking(db, shop.id, trip, "Still Coming", "coral-sands");
    await referredBooking(db, shop.id, trip, "Called Off", "coral-sands", "cancelled");

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.partnerReferredSeats).toBe(1);
  });

  it("cannot hold a referred seat whose own shop_id doesn't match the trip's (CR-007)", async () => {
    // The `bookings_trip_shop_fk` composite key refuses a seat carrying another shop's id.
    const { db, shop } = ctx;
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-referral-test", timezone: "UTC" })
      .returning();
    if (!otherShop) throw new Error("second shop insert failed");
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    await referredBooking(db, shop.id, trip, "Ours", "coral-sands");
    expect((await getMonthlyReport(db, shop.id, JUNE_START, JULY_START)).partnerReferredSeats).toBe(
      1,
    );
    expect(
      (await getMonthlyReport(db, otherShop.id, JUNE_START, JULY_START)).partnerReferredSeats,
    ).toBe(0);
    // Last: a refused insert aborts the transaction.
    await expect(
      referredBooking(db, otherShop.id, trip, "Theirs", "coral-sands"),
    ).rejects.toThrow();
  });

  it("excludes a referred seat on a canceled departure", async () => {
    // The seats figure this is a slice of counts live departures only, so a
    // called-off trip's referred seats must not be in the total either. Nothing
    // else pins the trip-status half: `check:live-trips` catches a dropped
    // the `trips` view, and nothing catches a dropped `ne(status, "cancelled")`.
    const { db, shop } = ctx;
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    await referredBooking(db, shop.id, trip, "Aboard A Canceled Boat", "coral-sands");
    await db.update(tripsWithDeleted).set(calledOffColumns()).where(eq(tripsWithDeleted.id, trip));

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.partnerReferredSeats).toBe(0);
    expect(summarizeMonth(report).seatsBooked).toBe(0);
  });
});

describe("pagedMonthlyReportTrips", () => {
  it("pages by number and never repeats or skips a trip", async () => {
    const { db, shop } = ctx;
    for (let day = 1; day <= 5; day++) {
      await makeTrip(db, shop.id, new Date(`2026-06-0${day}T10:00:00Z`), 4, `Trip ${day}`);
    }

    const all = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(all.trips.length).toBeGreaterThanOrEqual(5);

    const sortedIds = [...all.trips]
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
      .map((trip) => trip.tripId);

    const first = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START, { limit: 2 });
    // The count is the month's trips, not the page's — it is what the pager
    // says out loud.
    expect(first.total).toBe(all.trips.length);
    expect(first.pageCount).toBe(Math.ceil(all.trips.length / 2));

    const seen: string[] = [];
    for (let page = 1; page <= first.pageCount; page++) {
      const chunk = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START, {
        page,
        limit: 2,
      });
      expect(chunk.page).toBe(page);
      expect(chunk.trips.length).toBeLessThanOrEqual(2);
      seen.push(...chunk.trips.map((trip) => trip.tripId));
    }
    expect(seen).toEqual(sortedIds);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("goes back a page as well as forward", async () => {
    const { db, shop } = ctx;
    for (let day = 1; day <= 4; day++) {
      await makeTrip(db, shop.id, new Date(`2026-06-0${day}T10:00:00Z`), 4, `Trip ${day}`);
    }
    const second = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START, {
      page: 2,
      limit: 2,
    });
    const back = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START, {
      page: second.page - 1,
      limit: 2,
    });
    const first = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START, {
      page: 1,
      limit: 2,
    });
    expect(back.trips.map((trip) => trip.tripId)).toEqual(first.trips.map((trip) => trip.tripId));
  });

  it("never truncates summarizeMonth's totals, even when the table page is tiny", async () => {
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Deep Dana");
    for (let day = 1; day <= 4; day++) {
      const tripId = await makeTrip(
        db,
        shop.id,
        new Date(`2026-06-1${day}T10:00:00Z`),
        1,
        `T${day}`,
      );
      const bookingId = await makeBooking(db, shop.id, tripId, diver);
      await pay(db, shop.id, bookingId, "paid", 10_000);
    }

    // A one-row display page — proof the headline metrics still see every
    // trip in the month, not just the page a viewer happens to be on.
    const tinyPage = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START, {
      limit: 1,
    });
    expect(tinyPage.trips).toHaveLength(1);
    expect(tinyPage.pageCount).toBeGreaterThan(1);

    const totals = summarizeMonth(await getMonthlyReport(db, shop.id, JUNE_START, JULY_START));
    expect(totals.tripCount).toBeGreaterThanOrEqual(4);
    expect(totals.seatsOffered).toBeGreaterThanOrEqual(4);
    expect(totals.seatsBooked).toBeGreaterThanOrEqual(4);
    expect(totals.atCapacityTrips).toBeGreaterThanOrEqual(4);
    expect(totals.revenueCents).toBeGreaterThanOrEqual(40_000);
  });

  it("treats a nonsensical page as the first and one past the end as the last", async () => {
    const { db, shop } = ctx;
    await makeTrip(db, shop.id, new Date("2026-06-02T10:00:00Z"), 4, "Trip A");
    await makeTrip(db, shop.id, new Date("2026-06-03T10:00:00Z"), 4, "Trip B");

    const all = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START);
    for (const requested of [0, -3, Number.NaN]) {
      const clamped = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START, {
        page: requested,
      });
      expect(clamped.page).toBe(1);
      expect(clamped.trips.map((trip) => trip.tripId)).toEqual(
        all.trips.map((trip) => trip.tripId),
      );
    }

    // A `?page=` bookmarked on a busier month, carried onto a quieter one by
    // the month arrows: the last real page, not an empty table.
    const past = await pagedMonthlyReportTrips(db, shop.id, JUNE_START, JULY_START, {
      page: 9,
      limit: 1,
    });
    expect(past.page).toBe(past.pageCount);
    expect(past.trips).toHaveLength(1);
  });
});

describe("earliestReportedTripStart", () => {
  it("returns the oldest scheduled departure, ignoring canceled ones", async () => {
    const { db, shop } = ctx;
    // Older than anything the demo seed lays down, so it is unambiguously the
    // floor whatever the seeded history happens to contain.
    const oldest = new Date("2019-03-04T09:00:00Z");
    await makeTrip(db, shop.id, new Date("2019-01-02T09:00:00Z"), 6, "Scrubbed", "cancelled");
    await makeTrip(db, shop.id, oldest, 6, "First ever");

    expect(await earliestReportedTripStart(db, shop.id)).toEqual(oldest);
  });

  it("is shop-scoped, and null for a shop that has never scheduled a trip", async () => {
    const { db, shop } = ctx;
    const [other] = await db
      .insert(shops)
      // A unique suffix, not a time read: `shops.slug` is unique and this
      // test inserts a second shop alongside the seeded one.
      .values({ name: "Empty Shop", slug: `empty-${crypto.randomUUID()}`, timezone: "UTC" })
      .returning();
    if (!other) throw new Error("failed to insert shop");

    expect(await earliestReportedTripStart(db, other.id)).toBeNull();
    expect(await earliestReportedTripStart(db, shop.id)).not.toBeNull();
  });
});

describe("earliestImportedFinancialHistoryDate", () => {
  it("uses the same eligible source-history boundary as the revenue aggregate", async () => {
    const { db, shop } = ctx;
    const person = await makePerson(db, shop.id, "Earliest Import");
    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: person,
      occurredOn: "2020-01-01",
      direction: "unknown",
      amountCents: 1_000,
      currency: "usd",
    });
    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: person,
      occurredOn: "2020-02-01",
      direction: "payment",
      amountCents: 1_000,
      currency: "eur",
    });
    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: person,
      occurredOn: "2020-03-01",
      direction: "refund",
      amountCents: 1_000,
      currency: "usd",
    });

    expect(await earliestImportedFinancialHistoryDate(db, shop.id, "usd")).toBe("2020-03-01");
    expect(await earliestImportedFinancialHistoryDate(db, shop.id, "eur")).toBe("2020-02-01");
  });
});

describe("canPerson, viewShopReports", () => {
  async function makeStaff(
    db: AppDb,
    shopId: string,
    role: Role,
    opts: { status?: "active" | "disabled"; deleted?: boolean } = {},
  ): Promise<string> {
    seq += 1;
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({
        shopId,
        fullName: `Staff ${seq}`,
        deletedAt: opts.deleted ? new Date("2026-06-01T00:00:00Z") : null,
      })
      .returning();
    if (!person) throw new Error("failed to insert staff");
    await db.insert(personRoles).values({ personId: person.id, role });
    await db.insert(userAccounts).values({
      personId: person.id,
      email: `staff.${seq}@example.com`,
      hashedPassword: "x",
      status: opts.status ?? "active",
    });
    return person.id;
  }

  it("admits an active owner or manager and refuses the daily crew", async () => {
    const { db, shop } = ctx;
    const owner = await makeStaff(db, shop.id, "owner");
    const manager = await makeStaff(db, shop.id, "manager");
    const captain = await makeStaff(db, shop.id, "captain");

    expect(await canPerson(db, shop.id, owner, "viewShopReports")).toBe(true);
    expect(await canPerson(db, shop.id, manager, "viewShopReports")).toBe(true);
    expect(await canPerson(db, shop.id, captain, "viewShopReports")).toBe(false);
  });

  it("refuses a demoted, disabled, deleted, or wrong-shop owner (closes the JWT window)", async () => {
    const { db, shop } = ctx;
    const disabled = await makeStaff(db, shop.id, "owner", { status: "disabled" });
    const deleted = await makeStaff(db, shop.id, "owner", { deleted: true });
    const owner = await makeStaff(db, shop.id, "owner");

    expect(await canPerson(db, shop.id, disabled, "viewShopReports")).toBe(false);
    expect(await canPerson(db, shop.id, deleted, "viewShopReports")).toBe(false);
    // Right person, wrong shop id — scoping holds.
    expect(
      await canPerson(db, "00000000-0000-0000-0000-000000000000", owner, "viewShopReports"),
    ).toBe(false);
  });
});

/**
 * **A partial refund has to leave the retained money in the report**.
 *
 * The base-revenue query used to filter on `paid`/`deposit_paid` alone, and
 * its own comment claimed it covered "refunds (excluded)" — true only while
 * every refund was total. A seat left `partly_refunded` and outside the list
 * would have reported the *whole* charge as nothing; left in the list at the
 * pre-refund figure it would have reported money the shop no longer has.
 * Neither is a rounding error: they are the two ways this number can lie to
 * the person deciding whether the season worked.
 */
describe("monthly revenue after a partial refund", () => {
  it("counts what the shop kept, not the whole charge and not zero", async () => {
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Partly Paula");
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    const booking = await makeBooking(db, shop.id, trip, diver);
    // $200 taken, $30 handed back after the second dive was called off.
    await pay(db, shop.id, booking, "partly_refunded", 17_000);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.revenueCents).toBe(17_000);
  });

  it("still drops a fully refunded seat to nothing", async () => {
    const { db, shop } = ctx;
    const diver = await makePerson(db, shop.id, "Refunded Rafa");
    const trip = await makeTrip(db, shop.id, new Date("2026-06-10T12:00:00Z"), 10, "Reef");
    const booking = await makeBooking(db, shop.id, trip, diver);
    await pay(db, shop.id, booking, "refunded", 0);

    const report = await getMonthlyReport(db, shop.id, JUNE_START, JULY_START);
    expect(report.revenueCents).toBe(0);
  });
});

describe("crewCountsByTrip (issue #700 — crew load, never a cost)", () => {
  it("counts distinct crew assigned per trip, batched across every trip in one query", async () => {
    const { db, shop } = ctx;
    const staff = await listStaff(db, shop.id);
    const [first, second] = staff;
    if (!first || !second) throw new Error("seeded shop needs at least two staff members");
    const thin = await makeTrip(db, shop.id, new Date("2026-06-05T12:00:00Z"), 10, "Thin charter");
    const crewed = await makeTrip(
      db,
      shop.id,
      new Date("2026-06-12T12:00:00Z"),
      10,
      "Fully crewed charter",
    );
    await setTripCrew(db, shop.id, crewed, [first.person.id, second.person.id]);

    const counts = await crewCountsByTrip(db, shop.id, [thin, crewed]);
    expect(counts.get(thin)).toBeUndefined();
    expect(counts.get(crewed)).toBe(2);
  });

  it("returns nothing for a trip ids list that is empty, without a query", async () => {
    const { db, shop } = ctx;
    expect(await crewCountsByTrip(db, shop.id, [])).toEqual(new Map());
  });

  it("never counts a genuinely different shop's crew against this trip id (CR-007)", async () => {
    const { db, shop } = ctx;
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-crew-count-test", timezone: "UTC" })
      .returning();
    if (!otherShop) throw new Error("second shop insert failed");
    const staff = await listStaff(db, shop.id);
    const [first] = staff;
    if (!first) throw new Error("seeded shop needs a staff member");
    const trip = await makeTrip(db, shop.id, new Date("2026-06-12T12:00:00Z"), 10, "Reef");
    await setTripCrew(db, shop.id, trip, [first.person.id]);

    expect(await crewCountsByTrip(db, otherShop.id, [trip])).toEqual(new Map());
  });
});

/**
 * **The day, the month and the year must tell one story**.
 *
 * The shop home's evening reading calls this same function over
 * `shopDayBounds` instead of `shopMonthBounds` — no second query, no second
 * derivation — because a figure a shop reads while closing the till has to
 * survive being read again on `/reports` the next morning. The invariant that
 * keeps it honest is not "a day reports something plausible", which passes
 * forever while the two drift; it is that the days of a month **add up to the
 * month**.
 *
 * The departure that makes this test sharp is the 10 PM one on the 30th:
 * 2026-06-30 22:00 in New York is 2026-07-01 02:00Z, so it is in June for the
 * shop and in July for a UTC box. Bracket a day or a month in UTC and this is
 * the boat that goes missing.
 */
describe("a day is the month's own derivation, over narrower bounds", () => {
  const TZ = "America/New_York";
  const JUNE = { year: 2026, month: 6 };
  /** 2026-06-30 22:00 in New York — in June for the shop, July in UTC. */
  const LATE_ON_THE_LAST_DAY = new Date("2026-07-01T02:00:00Z");
  /** 2026-06-01 01:00 in New York — the same trap at the other end. */
  const EARLY_ON_THE_FIRST_DAY = new Date("2026-06-01T05:00:00Z");
  const MIDMONTH = new Date("2026-06-15T13:00:00Z");
  /**
   * 2026-06-15 00:00 in New York — the boundary instant itself, which is the
   * only kind of departure that can prove a window is half-open. An inclusive
   * end counts this boat on both the 14th and the 15th, and the sum stops
   * matching the month.
   */
  const ON_THE_STROKE = new Date("2026-06-15T04:00:00Z");

  async function juneShop() {
    const { db, shop } = ctx;
    await db.update(shops).set({ timezone: TZ }).where(eq(shops.id, shop.id));
    const diver = await makePerson(db, shop.id, "Windowed Wanda");

    const lastNight = await makeTrip(db, shop.id, LATE_ON_THE_LAST_DAY, 8, "Night of the 30th");
    await pay(db, shop.id, await makeBooking(db, shop.id, lastNight, diver), "paid", 21_000);

    const firstDawn = await makeTrip(db, shop.id, EARLY_ON_THE_FIRST_DAY, 8, "Dawn of the 1st");
    await pay(db, shop.id, await makeBooking(db, shop.id, firstDawn, diver), "paid", 13_000);

    const ordinary = await makeTrip(db, shop.id, MIDMONTH, 8, "An ordinary Monday");
    const ordinaryBooking = await makeBooking(db, shop.id, ordinary, diver);
    await pay(db, shop.id, ordinaryBooking, "paid", 17_000);
    // Tips ride the same window as everything else — anchored to the boat's
    // departure, never to when the diver tapped the recap link.
    await makeTip(db, shop.id, ordinaryBooking, 4_000);
    const midnight = await makeTrip(db, shop.id, ON_THE_STROKE, 8, "On the stroke of midnight");
    await pay(db, shop.id, await makeBooking(db, shop.id, midnight, diver), "paid", 5_000);

    // Imported history buckets by its own calendar date in the shop's zone,
    // which is a second way a day and a month can disagree.
    await addImportedFinancialHistory(db, {
      shopId: shop.id,
      personId: diver,
      occurredOn: "2026-06-20",
      direction: "payment",
      amountCents: 9_000,
      currency: "usd",
    });

    return { db, shop };
  }

  /** Every shop-local day of June 2026, in order, as UTC-bracketed windows. */
  function juneDays() {
    const month = shopMonthBounds(JUNE, TZ);
    const days: { from: Date; to: Date }[] = [];
    for (let index = 0; index < 30; index += 1) {
      days.push(shopDayBounds(shiftInstantByCalendarDays(month.from, index, TZ), TZ));
    }
    return { month, days };
  }

  it("tiles the month exactly, with no instant in two days or none", async () => {
    // The arithmetic below is only meaningful if the windows partition the
    // month, so that is asserted first rather than assumed.
    const { month, days } = juneDays();
    expect(days[0]?.from.toISOString()).toBe(month.from.toISOString());
    expect(days.at(-1)?.to.toISOString()).toBe(month.to.toISOString());
    for (let index = 1; index < days.length; index += 1) {
      expect(days[index]?.from.toISOString()).toBe(days[index - 1]?.to.toISOString());
    }
  });

  it("adds the days of a month up to the month", async () => {
    const { db, shop } = await juneShop();
    const { month, days } = juneDays();
    const options = { currency: "usd", timeZone: TZ };

    const wholeMonth = summarizeMonth(
      await getMonthlyReport(db, shop.id, month.from, month.to, options),
    );
    const daily: MonthlyReport[] = [];
    for (const day of days) {
      daily.push(summarizeMonth(await getMonthlyReport(db, shop.id, day.from, day.to, options)));
    }
    const summed = (pick: (report: (typeof daily)[number]) => number) =>
      daily.reduce((total, report) => total + pick(report), 0);

    expect(summed((report) => report.tripCount)).toBe(wholeMonth.tripCount);
    expect(summed((report) => report.seatsBooked)).toBe(wholeMonth.seatsBooked);
    expect(summed((report) => report.revenueCents)).toBe(wholeMonth.revenueCents);
    expect(summed((report) => report.tipsCents)).toBe(wholeMonth.tipsCents);
    expect(summed((report) => report.taxCents)).toBe(wholeMonth.taxCents);
    expect(summed((report) => report.importedPaymentCents)).toBe(wholeMonth.importedPaymentCents);
    // A month with nothing in it would satisfy every line above, so the
    // fixture's own money has to be in there for the equality to mean
    // anything.
    expect(wholeMonth.revenueCents).toBeGreaterThan(0);
    expect(wholeMonth.tipsCents).toBeGreaterThan(0);
  });

  it("brackets the shop's own day, in instants a reader can check by hand", () => {
    // Written out rather than derived, because a test that computes both
    // sides with `shopDayBounds` agrees with any bounds helper — a UTC one
    // included. New York is UTC-4 in June, so the shop's 30th opens at 04:00Z
    // on the 30th and closes at 04:00Z on 1 July, which is how a boat leaving
    // at 02:00Z on 1 July is still the 30th's.
    expect(shopDayBounds(LATE_ON_THE_LAST_DAY, TZ)).toEqual({
      from: new Date("2026-06-30T04:00:00Z"),
      to: new Date("2026-07-01T04:00:00Z"),
    });
  });

  it("files the last night's boat under the shop's 30th, never a UTC 1st", async () => {
    const { db, shop } = await juneShop();
    const options = { currency: "usd", timeZone: TZ };
    const titlesBetween = async (from: string, to: string) => {
      const report = await getMonthlyReport(db, shop.id, new Date(from), new Date(to), options);
      return report.trips.map((trip) => trip.title);
    };

    // The shop's 30th of June, then its 1st of July — the day a UTC
    // bracketing would have filed that boat under.
    expect(await titlesBetween("2026-06-30T04:00:00Z", "2026-07-01T04:00:00Z")).toContain(
      "Night of the 30th",
    );
    expect(await titlesBetween("2026-07-01T04:00:00Z", "2026-07-02T04:00:00Z")).not.toContain(
      "Night of the 30th",
    );
    // The same trap at the other end: the shop's 1st holds the dawn boat, and
    // the shop's 31st of May does not.
    expect(await titlesBetween("2026-06-01T04:00:00Z", "2026-06-02T04:00:00Z")).toContain(
      "Dawn of the 1st",
    );
    expect(await titlesBetween("2026-05-31T04:00:00Z", "2026-06-01T04:00:00Z")).not.toContain(
      "Dawn of the 1st",
    );
  });
});
