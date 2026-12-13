import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import type { AppDb } from "@/db/client";
import { bookings, orders, tripsWithDeleted } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import type { Role } from "@/lib/accounts/authz";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { findElements, ordersHrefs } from "@/test/jsx-inspect";
import { nextHeadersStub } from "@/test/next-headers";
import { OrdersToolbar } from "./_components/OrdersToolbar";
import { ledgerDays, SHOP_SLUG } from "./page.test-support";

const ctx = fileScopedShopContext();

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});

vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn<() => Promise<DiveDaySession | null>>() }));

vi.mock("next/headers", () => nextHeadersStub());

const { getDb } = await import("@/db/client");

const authModule = (await import("@/db/accounts/auth")) as unknown as {
  auth: ReturnType<typeof vi.fn<() => Promise<DiveDaySession | null>>>;
};

const auth = authModule.auth;
const OrdersIndexPage = (await import("./page")).default;

async function sessionFor(role: Role): Promise<{ db: AppDb; session: DiveDaySession }> {
  const db: AppDb = ctx.db;
  const shop = await getShopBySlug(db, SHOP_SLUG);
  if (!shop) throw new Error("demo shop missing");
  const member = (await listShopStaff(db, shop.id)).find((staff) => staff.roles.includes(role));
  if (!member) throw new Error(`the seed has no ${role}`);
  return {
    db,
    session: {
      user: {
        personId: member.personId,
        shopId: shop.id,
        shopSlug: SHOP_SLUG,
        name: member.fullName,
        email: "staff@demo.invalid",
        roles: member.roles,
      },
    },
  };
}

const QUEUES = new Set<unknown>(Object.values(await import("./_components/OwedMoneyQueues")));

function expandQueues(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expandQueues);
  if (node === null || typeof node !== "object" || !("props" in node)) return node;
  const element = node as { type: unknown; props: Record<string, unknown> };
  if (QUEUES.has(element.type)) {
    return expandQueues((element.type as (props: unknown) => unknown)(element.props));
  }
  return {
    ...element,
    props: { ...element.props, children: expandQueues(element.props.children) },
  };
}

async function renderWith(searchParams: Record<string, string> = {}) {
  return expandQueues(
    await OrdersIndexPage({
      params: Promise.resolve({ shopSlug: SHOP_SLUG }),
      searchParams: Promise.resolve(searchParams),
    }),
  ) as Awaited<ReturnType<typeof OrdersIndexPage>>;
}

/** One per order the page decided to list, across every day group. */
const listedOrders = (element: unknown) =>
  ledgerDays(element).reduce((total, day) => total + day.rows.length, 0);

/** The toolbar the page built, or `undefined` when it stood down entirely. */
function toolbarProps(element: unknown) {
  return findElements<{ personId?: string; tripId?: string; clearHref?: string }>(
    element,
    OrdersToolbar,
  )[0]?.props;
}

/*
 * `?tripId=` — where the trip pulse's "N orders are awaiting payment ›" lands.
 * The database layer has always been able to filter by departure; until this,
 * the page dropped the param on the floor and the fact opened on every open
 * order the shop had, which is the one thing a pulse fact must never do.
 */
describe("the trip filter", () => {
  const TRIP_TITLE = "Two-Tank Reef — Molasses & French";

  /**
   * A shop whose seeded reef trip carries one open invoice against a seat.
   *
   * The demo seed has open orders (`seed/orders.ts`) and booking-linked orders
   * (`seed/history.ts`) but no order that is both, so the departure filter has
   * nothing of its own to find until this writes one. The whole fixture is one
   * database, shared by every render in a test: trip ids are random per seed,
   * so a `tripId` read from one `seededTestDb` means nothing in the next.
   */
  async function shopWithAnInvoicedSeat() {
    const { db, session } = await sessionFor("owner");
    const shopId = session.user.shopId;
    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(and(eq(tripsWithDeleted.shopId, shopId), eq(tripsWithDeleted.title, TRIP_TITLE)))
      .limit(1);
    if (!trip) throw new Error(`the seed has no trip titled ${TRIP_TITLE}`);
    const [booking] = await db
      .select({ id: bookings.id, personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.tripId, trip.id))
      .limit(1);
    if (!booking) throw new Error("the seeded reef trip has no bookings");
    const invoice = (kind: string, bookingId: string | null) => ({
      shopId,
      bookingId,
      personId: booking.personId,
      createdByPersonId: session.user.personId,
      status: "open" as const,
      currency: "usd" as const,
      totalCents: 12_000,
      amountPaidCents: 0,
      description: `${kind} balance`,
      stripeAccountId: "acct_test",
      stripeCustomerId: `cus_test_${trip.id}`,
      stripeInvoiceId: `in_test_${kind}_${trip.id}`,
      createdAt: nowDate(),
      updatedAt: nowDate(),
    });
    // One against a seat on the reef trip, and one counter sale on no trip at
    // all — so "narrowed" is a claim with something to narrow away from.
    await db.insert(orders).values([invoice("seat", booking.id), invoice("counter", null)]);
    vi.mocked(getDb).mockResolvedValue(db);
    vi.mocked(auth).mockResolvedValue(session);
    return { tripId: trip.id };
  }

  it("narrows the list to that departure's orders", async () => {
    const { tripId } = await shopWithAnInvoicedSeat();

    // Unfiltered, the counter sale is on screen too — so the filtered render
    // below is demonstrably dropping rows rather than finding an already-empty
    // page.
    expect(listedOrders(await renderWith({ status: "open", range: "all" }))).toBeGreaterThan(1);

    // The shape the trip pulse's "N orders are awaiting payment ›" links to.
    expect(listedOrders(await renderWith({ tripId, status: "open", range: "all" }))).toBe(1);
  });

  it("keeps the departure in the toolbar", async () => {
    const { tripId } = await shopWithAnInvoicedSeat();
    const element = await renderWith({ tripId, status: "open", range: "all" });

    // The departure has no control of its own — it arrives from the trip
    // pulse's link — so the toolbar carries it as a hidden rider. Without it,
    // changing the status silently widens the list back out to the whole shop,
    // which is what this form's missing `personId` used to do.
    expect(toolbarProps(element)?.tripId).toBe(tripId);
  });

  it("treats a malformed departure id as no filter at all", async () => {
    await shopWithAnInvoicedSeat();
    // `trips.id` is a `uuid` column: a stray `?tripId=` reaching the query is
    // not an empty list but a thrown "invalid input syntax for type uuid". The
    // same courtesy `?from=`/`?to=` already get — a mistyped param is not a
    // filter, and never a 500.
    const element = await renderWith({ tripId: "nope", status: "open", range: "all" });
    expect(listedOrders(element)).toBeGreaterThan(1);
    expect(ordersHrefs(element).filter((href) => href.includes("tripId="))).toEqual([]);
  });

  it("still says which departure it filtered for when nothing matches", async () => {
    const { tripId } = await shopWithAnInvoicedSeat();
    // No order on this trip was ever voided, so this is the empty screen —
    // which is exactly where "orders for which boat?" needs answering. The
    // line renders only when the *lookup* found a title, never off `rows[0]`,
    // and it carries the way back to the departure itself.
    const element = await renderWith({ tripId, status: "void" });
    expect(listedOrders(element)).toBe(0);
    expect(ordersHrefs(element)).toContain(`/shop/${SHOP_SLUG}/trips/${tripId}`);
  });
});

/*
 * `?personId=` — the roster's and the diver record's link into this page. It
 * was the one filter here that still handed its raw string to a `uuid` column,
 * so a truncated link 500'd a staff page (FU-20260814-orders-stray-person-id-500).
 */
describe("the diver filter", () => {
  /**
   * A shop billing two different divers — so "narrowed to one of them" is a
   * claim with something to narrow away from. The lean unit-test template is
   * deliberately order-free (`src/db/seed/index.ts`), so the rows are written here.
   */
  async function shopWithOrders() {
    const { db, session } = await sessionFor("owner");
    const shopId = session.user.shopId;
    const booked = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .where(eq(tripsWithDeleted.shopId, shopId));
    const [first, second] = [...new Set(booked.map((row) => row.personId))];
    if (!first || !second) throw new Error("the seed has fewer than two booked divers");
    await db.insert(orders).values(
      [first, second].map((personId, index) => ({
        shopId,
        bookingId: null,
        personId,
        createdByPersonId: session.user.personId,
        status: "open" as const,
        currency: "usd" as const,
        totalCents: 9_000,
        amountPaidCents: 0,
        description: `counter sale ${index}`,
        stripeAccountId: "acct_test",
        stripeCustomerId: `cus_test_person_${index}`,
        stripeInvoiceId: `in_test_person_${index}`,
        createdAt: nowDate(),
        updatedAt: nowDate(),
      })),
    );
    vi.mocked(getDb).mockResolvedValue(db);
    vi.mocked(auth).mockResolvedValue(session);
    return { personId: first };
  }

  it("narrows the list to that diver's orders", async () => {
    const { personId } = await shopWithOrders();
    // The claim the malformed case below rests on: this filter is live, so
    // "unfiltered" is a distinguishable outcome rather than the only one.
    expect(listedOrders(await renderWith({ range: "all" }))).toBeGreaterThan(1);
    expect(listedOrders(await renderWith({ personId, range: "all" }))).toBe(1);
  });

  it("treats a malformed diver id as no filter at all", async () => {
    await shopWithOrders();
    const all = listedOrders(await renderWith({ range: "all" }));
    // `orders.person_id` is a `uuid` column, so a stray `?personId=nope`
    // reaching the query is not an empty list but a thrown "invalid input
    // syntax for type uuid" — a 500 on a page a staffer only mistyped their
    // way onto. Same courtesy `?status=`, `?from=`, `?to=` and `?tripId=` get.
    const element = await renderWith({ personId: "nope", range: "all" });
    expect(listedOrders(element)).toBe(all);
    // And it leaves no trace: no hidden rider, no filter pinned on the page's
    // own links, so the staffer is not carrying the bad id around with them.
    expect(toolbarProps(element)?.personId).toBeUndefined();
    expect(ordersHrefs(element).filter((href) => href.includes("personId="))).toEqual([]);
  });
});
