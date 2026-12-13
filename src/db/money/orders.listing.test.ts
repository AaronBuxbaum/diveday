import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orders, peopleWithRemoved } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { dbNow, fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { countOpenTripOrders, createOrder, listShopOrders, pagedOrdersByDay } from "./orders";
import {
  connectedShop,
  fakeInvoicing,
  invoiceIdOf,
  lineItems,
  markOrderPaidByInvoiceId,
  orderContextFor,
} from "./orders.test-support";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

const fileCtx = fileScopedShopContext();
const historyCtx = fileScopedShopContext({ history: true });
const orderContext = orderContextFor(fileCtx);

describe("orders", () => {
  describe("listShopOrders", () => {
    it("filters by status, diver, and date range — the /orders index's three filters", async () => {
      const { db, shop, reef, entry, staff } = await orderContext();
      await upsertShopStripeAccount(db, shop.id, "acct_123");
      await setShopStripeAccountStatus(db, "acct_123", {
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
      const roster = await getTripRoster(db, shop.id, reef.id);
      const other = roster.find((row) => row.person.id !== entry.person.id);
      if (!other) throw new Error("expected a second diver on the seeded reef trip");

      const openResult = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          lineItems,
        },
        fakeInvoicing(),
      );
      if (!openResult.ok) throw new Error("expected the open order to be created");

      const paidResult = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: other.person.id,
          createdByPersonId: staff,
          lineItems,
        },
        fakeInvoicing({
          async createInvoice(request) {
            const totalCents = request.lineItems.reduce(
              (sum, item) => sum + item.quantity * item.unitAmountCents,
              0,
            );
            return {
              status: "created",
              stripeCustomerId: "cus_paid",
              stripeInvoiceId: "in_paid",
              stripeStatus: "paid",
              hostedInvoiceUrl: null,
              invoicePdfUrl: null,
              totalCents,
              taxCents: 0,
            };
          },
        }),
      );
      if (!paidResult.ok) throw new Error("expected the paid order to be created");

      // No filter: every order this shop has ever sent, newest first.
      const all = await listShopOrders(db, shop.id);
      const allIds = all.rows.map((row) => row.order.id);
      expect(allIds).toContain(openResult.order.id);
      expect(allIds).toContain(paidResult.order.id);

      // Status.
      const paidOnly = await listShopOrders(db, shop.id, { status: "paid" });
      expect(paidOnly.rows.map((row) => row.order.id)).toEqual([paidResult.order.id]);

      // Diver, by exact id (the roster/diver-record "view orders" link) and by
      // a name substring (the index page's own search box).
      const forEntry = await listShopOrders(db, shop.id, { personId: entry.person.id });
      expect(forEntry.rows.map((row) => row.order.id)).toEqual([openResult.order.id]);
      const byNameFragment = await listShopOrders(db, shop.id, {
        personQuery: other.person.fullName.slice(0, 4),
      });
      expect(byNameFragment.rows.map((row) => row.order.id)).toContain(paidResult.order.id);
      expect(byNameFragment.rows.map((row) => row.order.id)).not.toContain(openResult.order.id);

      // Date range: a window around now catches both; a window that closes
      // before now catches neither (Reports' "revenue rows" link a month range
      // this same way).
      // Bounded around the app clock, which stamps `orders.created_at`.
      const dbTime = nowDate().getTime();
      const soon = new Date(dbTime + 60_000);
      const justNow = new Date(dbTime - 60_000);
      const longAgo = new Date("2000-01-01T00:00:00Z");
      const inRange = await listShopOrders(db, shop.id, { from: justNow, to: soon });
      expect(inRange.rows.map((row) => row.order.id)).toEqual(
        expect.arrayContaining([openResult.order.id, paidResult.order.id]),
      );
      const outOfRange = await listShopOrders(db, shop.id, { from: longAgo, to: justNow });
      expect(outOfRange.rows.map((row) => row.order.id)).not.toEqual(
        expect.arrayContaining([openResult.order.id, paidResult.order.id]),
      );
    });

    /**
     * The index is bounded in the query, not by the caller remembering to slice.
     * A shop that has traded for a season has thousands of invoices; the demo
     * shop alone seeds 323, which rendered a ~17,700px page.
     */
    it("pages the index, keeps the total, and never repeats or drops a row", async () => {
      const { db, shop } = historyCtx;

      const first = await listShopOrders(db, shop.id, {}, { page: 1, pageSize: 10 });
      expect(first.rows).toHaveLength(10);
      expect(first.page).toBe(1);
      // The total counts every match, not just this page — it is what the
      // "323 orders" line in the pager reads.
      expect(first.total).toBeGreaterThan(10);
      expect(first.pageCount).toBe(Math.ceil(first.total / 10));

      const second = await listShopOrders(db, shop.id, {}, { page: 2, pageSize: 10 });
      expect(second.rows).toHaveLength(10);
      expect(second.total).toBe(first.total);

      // The seed writes several orders within the same second, so ordering by
      // `created_at` alone would let a row straddle the boundary. The id
      // tiebreak is what makes the two pages disjoint.
      const firstIds = first.rows.map((row) => row.order.id);
      const secondIds = second.rows.map((row) => row.order.id);
      expect(new Set([...firstIds, ...secondIds]).size).toBe(20);

      // Walking every page visits each order exactly once.
      const seen = new Set<string>();
      for (let page = 1; page <= first.pageCount; page++) {
        const chunk = await listShopOrders(db, shop.id, {}, { page, pageSize: 10 });
        for (const row of chunk.rows) seen.add(row.order.id);
      }
      expect(seen.size).toBe(first.total);
    });

    it("treats a hand-typed page below 1 as the first page rather than a negative offset", async () => {
      const { db, shop } = historyCtx;
      const first = await listShopOrders(db, shop.id, {}, { page: 1, pageSize: 5 });
      for (const requested of [0, -3, Number.NaN]) {
        const clamped = await listShopOrders(db, shop.id, {}, { page: requested, pageSize: 5 });
        expect(clamped.page).toBe(1);
        expect(clamped.rows.map((row) => row.order.id)).toEqual(
          first.rows.map((row) => row.order.id),
        );
      }
    });

    it("reports one page and no pager when a shop has fewer orders than a page holds", async () => {
      const { db, shop } = await orderContext();
      const empty = await listShopOrders(db, shop.id);
      expect(empty.pageCount).toBe(1);
      expect(empty.total).toBe(0);
      expect(empty.rows).toEqual([]);
    });

    it("is tenant-safe: another shop's filter sees none of this shop's orders", async () => {
      const { db, shop, entry, staff } = await orderContext();
      await upsertShopStripeAccount(db, shop.id, "acct_123");
      await setShopStripeAccountStatus(db, "acct_123", {
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
      const result = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          lineItems,
        },
        fakeInvoicing(),
      );
      if (!result.ok) throw new Error("expected order creation to succeed");

      const otherShopId = "00000000-0000-4000-8000-000000000000";
      const otherShopOrders = await listShopOrders(db, otherShopId);
      expect(otherShopOrders.rows.map((row) => row.order.id)).not.toContain(result.order.id);
    });
  });

  /**
   * The trip pulse's money fact. What it has to get right is not the count —
   * it is *which* orders the count is of, because the fact links to the Orders
   * index filtered the same way and a staffer who taps "2 orders are awaiting
   * payment" and finds one row stops trusting the strip.
   */
  describe("countOpenTripOrders", () => {
    it("counts only this trip's open orders — not paid ones, another trip's, or an unbooked invoice", async () => {
      const { db, shop, reef, entry, staff } = await orderContext();
      await connectedShop(db, shop.id);
      // One invoicing fake for the whole test: each instance mints invoice ids
      // from its own counter, and two of them would collide on `in_1`.
      const invoicing = fakeInvoicing();

      // A departure with no invoices raised against it says nothing at all —
      // the pulse renders no fact (principle 9: "none" is not a status).
      expect(await countOpenTripOrders(db, shop.id, reef.id)).toBe(0);

      const open = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          bookingId: entry.booking.id,
          lineItems,
        },
        invoicing,
      );
      if (!open.ok) throw new Error("expected the open order to be created");
      expect(await countOpenTripOrders(db, shop.id, reef.id)).toBe(1);

      // An invoice Stripe has since reported paid is not work — settling it is
      // exactly what makes the fact disappear.
      const paid = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          bookingId: entry.booking.id,
          lineItems,
        },
        invoicing,
      );
      if (!paid.ok) throw new Error("expected the second order to be created");
      expect(await countOpenTripOrders(db, shop.id, reef.id)).toBe(2);
      await markOrderPaidByInvoiceId(db, invoiceIdOf(paid.order), paid.order.totalCents);
      expect(await countOpenTripOrders(db, shop.id, reef.id)).toBe(1);

      // A shop-wide invoice (a gear sale, a course deposit taken off any
      // booking) belongs to no departure, so no departure's pulse claims it.
      const unbooked = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          lineItems,
        },
        invoicing,
      );
      if (!unbooked.ok) throw new Error("expected the unbooked order to be created");
      expect(await countOpenTripOrders(db, shop.id, reef.id)).toBe(1);

      // …and an open order on a *different* departure stays on that departure.
      const upcoming = await upcomingTripsWithCounts(db, shop.id, new Date(0));
      const otherTrip = upcoming.find((trip) => trip.id !== reef.id && trip.booked > 0);
      if (!otherTrip) throw new Error("demo shop is missing a second booked trip");
      const [otherEntry] = await getTripRoster(db, shop.id, otherTrip.id);
      if (!otherEntry) throw new Error("demo booking missing on the second trip");
      const elsewhere = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: otherEntry.person.id,
          createdByPersonId: staff,
          bookingId: otherEntry.booking.id,
          lineItems,
        },
        invoicing,
      );
      if (!elsewhere.ok) throw new Error("expected the other trip’s order to be created");
      expect(await countOpenTripOrders(db, shop.id, reef.id)).toBe(1);
      expect(await countOpenTripOrders(db, shop.id, otherTrip.id)).toBe(1);
    });

    it("agrees with the Orders index the fact links to, and stays inside the tenant", async () => {
      const { db, shop, reef, entry, staff } = await orderContext();
      await connectedShop(db, shop.id);
      const created = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          bookingId: entry.booking.id,
          lineItems,
        },
        fakeInvoicing(),
      );
      if (!created.ok) throw new Error("expected the order to be created");

      // The contract the pulse depends on: the number on the strip is the
      // number of rows behind `?tripId=…&status=open`.
      const filtered = await listShopOrders(db, shop.id, { tripId: reef.id, status: "open" });
      expect(filtered.total).toBe(await countOpenTripOrders(db, shop.id, reef.id));
      expect(filtered.rows.map((row) => row.order.id)).toEqual([created.order.id]);

      const otherShopId = "00000000-0000-4000-8000-000000000000";
      expect(await countOpenTripOrders(db, otherShopId, reef.id)).toBe(0);
    });
  });
});

/**
 * The day ledger's arithmetic — ADR 20260827-clearwater-surface-language,
 * decision 7. A group header states three things a row no longer repeats (the
 * date, the day's count, the day's money), and every one of them has to hold
 * under the same filter and across a page boundary, or the header is a
 * confident wrong number on a money screen.
 */
describe("pagedOrdersByDay", () => {
  /** New York, because that is where the seeded shop is and the day is *its* day. */
  const SHOP_TZ = "America/New_York";

  async function ledgerFixture() {
    const { db, shop } = fileCtx;
    const staff = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const [diver] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!diver) throw new Error("the seeded shop has no people");

    let counter = 0;
    async function invoice(patch: {
      createdAt: Date;
      totalCents?: number;
      status?: "open" | "paid" | "void" | "partly_refunded";
      refundedCents?: number;
      currency?: (typeof orders.$inferInsert)["currency"];
    }) {
      counter += 1;
      const status = patch.status ?? "paid";
      const totalCents = patch.totalCents ?? 10_000;
      const refundedCents = patch.refundedCents ?? 0;
      await db.insert(orders).values({
        shopId: shop.id,
        personId: diver.id,
        createdByPersonId: staff,
        status,
        currency: patch.currency ?? "usd",
        totalCents,
        amountPaidCents: status === "partly_refunded" ? totalCents - refundedCents : 0,
        refundedCents,
        paidAt: status === "open" || status === "void" ? null : patch.createdAt,
        voidedAt: status === "void" ? patch.createdAt : null,
        refundedAt: status === "partly_refunded" ? patch.createdAt : null,
        stripeAccountId: "acct_ledger",
        stripeCustomerId: "cus_ledger",
        stripeInvoiceId: `in_ledger_${counter}`,
        createdAt: patch.createdAt,
        updatedAt: patch.createdAt,
      });
    }
    return { db, shop, invoice };
  }

  // The seeded shop's own money (its demo seats paid online, which the ledger
  // lists beside orders) is all from
  // before August; these tests read only the orders they write.
  const AUGUST_ON = { from: new Date("2026-08-01T00:00:00Z") };

  it("files each order under the day the shop was in, not the day UTC was in", async () => {
    const { db, shop, invoice } = await ledgerFixture();
    // 02:00Z on the 27th is 22:00 on the 26th in New York. A ledger grouped by
    // the server's day would file this under Thursday and show the shop an
    // order it has no memory of taking that morning.
    await invoice({ createdAt: new Date("2026-08-27T02:00:00Z") });
    await invoice({ createdAt: new Date("2026-08-27T13:00:00Z") });
    await invoice({ createdAt: new Date("2026-08-27T15:00:00Z") });

    const ledger = await pagedOrdersByDay(db, shop.id, SHOP_TZ, AUGUST_ON, { pageSize: 20 });
    expect(ledger.groups.map((group) => group.day)).toEqual(["2026-08-27", "2026-08-26"]);
    expect(ledger.groups.map((group) => group.count)).toEqual([2, 1]);
    expect(ledger.groups.flatMap((group) => group.orders)).toHaveLength(3);
  });

  it("gives a day the subtotal of exactly the rows the filter left it", async () => {
    const { db, shop, invoice } = await ledgerFixture();
    const day = "2026-08-27T14:00:00Z";
    await invoice({ createdAt: new Date(day), status: "open", totalCents: 12_000 });
    await invoice({ createdAt: new Date(day), status: "paid", totalCents: 9_000 });

    const everything = await pagedOrdersByDay(db, shop.id, SHOP_TZ, AUGUST_ON, { pageSize: 20 });
    expect(everything.groups[0]?.count).toBe(2);
    expect(everything.groups[0]?.subtotals).toEqual([{ currency: "usd", cents: 21_000 }]);

    // The pager-scope rule of ADR 20260803-one-pagination-model, applied to a
    // subtotal: a header summing rows the filter removed is the same lie as a
    // pager promising pages that render nothing.
    const openOnly = await pagedOrdersByDay(
      db,
      shop.id,
      SHOP_TZ,
      { status: "open" },
      { pageSize: 20 },
    );
    expect(openOnly.groups[0]?.count).toBe(1);
    expect(openOnly.groups[0]?.subtotals).toEqual([{ currency: "usd", cents: 12_000 }]);
  });

  it("drops a void order out of the money and counts a refund at its net", async () => {
    const { db, shop, invoice } = await ledgerFixture();
    const day = "2026-08-27T14:00:00Z";
    await invoice({ createdAt: new Date(day), status: "paid", totalCents: 10_000 });
    await invoice({ createdAt: new Date(day), status: "void", totalCents: 50_000 });
    await invoice({
      createdAt: new Date(day),
      status: "partly_refunded",
      totalCents: 20_000,
      refundedCents: 5_000,
    });

    const ledger = await pagedOrdersByDay(db, shop.id, SHOP_TZ, AUGUST_ON, { pageSize: 20 });
    // Three rows on screen, and the day is worth what it actually kept:
    // 10,000 + 0 + 15,000. The question a day's foot answers is "what came
    // in", so an invoice that was cancelled is worth nothing and one that gave
    // money back is worth what is left.
    expect(ledger.groups[0]?.count).toBe(3);
    expect(ledger.groups[0]?.subtotals).toEqual([{ currency: "usd", cents: 25_000 }]);
  });

  it("restates a split day on the next page, with the whole day's money either side", async () => {
    const { db, shop, invoice } = await ledgerFixture();
    await invoice({ createdAt: new Date("2026-08-27T16:00:00Z"), totalCents: 10_000 });
    await invoice({ createdAt: new Date("2026-08-27T15:00:00Z"), totalCents: 20_000 });
    await invoice({ createdAt: new Date("2026-08-27T14:00:00Z"), totalCents: 30_000 });

    const first = await pagedOrdersByDay(db, shop.id, SHOP_TZ, AUGUST_ON, { page: 1, pageSize: 2 });
    expect(first.groups).toHaveLength(1);
    expect(first.groups[0]?.orders).toHaveLength(2);
    expect(first.groups[0]?.continued).toBe(false);

    const second = await pagedOrdersByDay(db, shop.id, SHOP_TZ, AUGUST_ON, {
      page: 2,
      pageSize: 2,
    });
    expect(second.groups).toHaveLength(1);
    expect(second.groups[0]?.orders).toHaveLength(1);
    // The header comes back rather than leaving page 2 opening on rows under
    // nothing — and it says so, because the subtotal beside it is the day's,
    // not the page slice's, and must not read as new money.
    expect(second.groups[0]?.continued).toBe(true);
    expect(second.groups[0]?.count).toBe(3);
    expect(second.groups[0]?.subtotals).toEqual([{ currency: "usd", cents: 60_000 }]);
    expect(first.groups[0]?.subtotals).toEqual([{ currency: "usd", cents: 60_000 }]);
  });

  it("searches what a row shows — the diver's name and the departure it names", async () => {
    const { db, shop, reef, entry, staff } = await orderContext();
    const raisedAt = await dbNow(db);
    await db.insert(orders).values({
      shopId: shop.id,
      bookingId: entry.booking.id,
      personId: entry.person.id,
      createdByPersonId: staff,
      status: "open",
      currency: "usd",
      totalCents: 12_000,
      amountPaidCents: 0,
      stripeAccountId: "acct_search",
      stripeCustomerId: "cus_search",
      stripeInvoiceId: "in_search_seat",
      createdAt: raisedAt,
      updatedAt: raisedAt,
    });

    // The muted middle column of that row renders the departure's title, so a
    // box captioned "Search diver or trip" that could not find it would read
    // as broken.
    const byTrip = await pagedOrdersByDay(
      db,
      shop.id,
      SHOP_TZ,
      { q: reef.title.slice(0, 9) },
      { pageSize: 20 },
    );
    expect(byTrip.page.total).toBe(1);

    const byDiver = await pagedOrdersByDay(
      db,
      shop.id,
      SHOP_TZ,
      { q: entry.person.fullName.slice(0, 4) },
      { pageSize: 20 },
    );
    expect(byDiver.page.total).toBe(1);

    const byNeither = await pagedOrdersByDay(
      db,
      shop.id,
      SHOP_TZ,
      { q: "nothing here" },
      { pageSize: 20 },
    );
    expect(byNeither.page.total).toBe(0);
    expect(byNeither.groups).toEqual([]);
  });
});
