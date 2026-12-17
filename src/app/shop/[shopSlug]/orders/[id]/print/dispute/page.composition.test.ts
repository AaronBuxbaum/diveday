import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { bookings, orders, personRoles } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import { canExportDisputeSheet, STAFF_ROLES } from "@/lib/accounts/authz";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { type Element, everyElement } from "@/test/server-tree";
import {
  redirectedTo,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import { SheetDocument } from "../../../../print/_components/SheetDocument";
import { ShopSheet } from "../../../../print/_components/ShopSheet";
import { DisputeSheetPaper } from "./_components/DisputeSheetPaper";

const ctx = fileScopedShopContext();
const steps = vi.hoisted(() => ({ log: [] as string[] }));

vi.mock("next/headers", () => nextHeadersStub());
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn<() => Promise<DiveDaySession | null>>() }));
vi.mock("@/features/money/dispute-sheet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/money/dispute-sheet")>();
  return {
    ...actual,
    getDisputeSheet: vi.fn(async (...args: Parameters<typeof actual.getDisputeSheet>) => {
      steps.log.push("read");
      return actual.getDisputeSheet(...args);
    }),
    recordDisputeSheetOpened: vi.fn(
      async (...args: Parameters<typeof actual.recordDisputeSheetOpened>) => {
        steps.log.push("record");
        return actual.recordDisputeSheetOpened(...args);
      },
    ),
  };
});

const { getDisputeSheet, recordDisputeSheetOpened } = await import(
  "@/features/money/dispute-sheet"
);
const { DisputeSheetPageBody } = await import("./page-body");
const { default: DisputeSheetPage } = await import("./page");
const { getDb } = await import("@/db/client");
const { auth } = (await import("@/db/accounts/auth")) as unknown as {
  auth: ReturnType<typeof vi.fn<() => Promise<DiveDaySession | null>>>;
};

async function seatOrder() {
  const [seat] = await ctx.db
    .select({ bookingId: bookings.id, personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.shopId, ctx.shop.id), eq(bookings.status, "booked")))
    .orderBy(asc(bookings.id))
    .limit(1);
  if (!seat) throw new Error("the seed has no booked seat");
  const owner = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  const [order] = await ctx.db
    .insert(orders)
    .values({
      shopId: ctx.shop.id,
      bookingId: seat.bookingId,
      personId: seat.personId,
      createdByPersonId: owner,
      status: "paid",
      currency: "usd",
      totalCents: 5400,
      taxCents: 400,
      amountPaidCents: 5400,
      description: "Trip deposit",
      stripeAccountId: "acct_dispute",
      stripeCustomerId: "cus_dispute",
      stripeInvoiceId: "in_dispute",
      paidAt: nowDate(),
    })
    .returning({ id: orders.id });
  if (!order) throw new Error("order insert failed");
  return order.id;
}

async function disputeSheet(orderId: string) {
  const shop = await getShopById(ctx.db, ctx.shop.id);
  if (!shop) throw new Error("demo shop missing");
  const owner = await seededStaffPersonId(ctx.db, shop.id, SEEDED_OWNER_EMAIL);
  steps.log = [];
  vi.mocked(recordDisputeSheetOpened).mockClear();
  vi.mocked(getDisputeSheet).mockClear();
  const tree = await DisputeSheetPageBody({
    surface: {
      db: ctx.db,
      shop,
      clock: shopClock(shop),
      session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
    },
    params: { shopSlug: shop.slug, id: orderId },
    searchParams: {},
  });
  return { tree: tree as Element, owner };
}

describe("the dispute sheet page", () => {
  it("gates on the export permission, then reads, then records the opening", async () => {
    const orderId = await seatOrder();
    const { owner } = await disputeSheet(orderId);
    expect(steps.log).toEqual(["read", "record"]);
    expect(vi.mocked(recordDisputeSheetOpened).mock.calls).toEqual([
      [ctx.db, ctx.shop.id, orderId, owner],
    ]);

    await expect(disputeSheet(crypto.randomUUID())).rejects.toThrow("NOT_FOUND");
    expect(steps.log).toEqual(["read"]);
    expect(recordDisputeSheetOpened).not.toHaveBeenCalled();
  });

  it("is a sheet of the shop's paper with the way back to the order, and no fork", async () => {
    const orderId = await seatOrder();
    const { tree } = await disputeSheet(orderId);
    expect(tree.type).toBe(SheetDocument);
    expect(tree.props.backHref).toBe(`/shop/${ctx.shop.slug}/orders/${orderId}`);
    expect(everyElement(tree).map((element) => element.type)).toEqual([
      SheetDocument,
      ShopSheet,
      DisputeSheetPaper,
    ]);
    const [paper] = everyElement(tree).filter((element) => element.type === DisputeSheetPaper);
    const read = await vi.mocked(getDisputeSheet).mock.results.at(-1)?.value;
    expect(read).toBeTruthy();
    expect(paper?.props.sheet).toBe(read);
    const classes = everyElement(tree).map((element) => String(element.props.className ?? ""));
    expect(classes.filter((name) => name.includes("print:"))).toEqual([]);
  });
});

async function openAs(role: (typeof STAFF_ROLES)[number], claimed: (typeof STAFF_ROLES)[number]) {
  const orderId = await seatOrder();
  const viewer = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  await ctx.db.delete(personRoles).where(eq(personRoles.personId, viewer));
  await ctx.db.insert(personRoles).values({ personId: viewer, role });
  vi.mocked(getDb).mockResolvedValue(ctx.db);
  vi.mocked(auth).mockResolvedValue({
    user: {
      personId: viewer,
      shopId: ctx.shop.id,
      shopSlug: ctx.shop.slug,
      name: "Viewer",
      email: SEEDED_OWNER_EMAIL,
      roles: [claimed],
    },
  });
  steps.log = [];
  vi.mocked(recordDisputeSheetOpened).mockClear();
  const page = () =>
    DisputeSheetPage({
      params: Promise.resolve({ shopSlug: ctx.shop.slug, id: orderId }),
      searchParams: Promise.resolve({}),
    });
  return { orderId, page };
}

describe("who may open the dispute sheet", () => {
  it("is decided by the export rule, which lets some staff roles in and keeps others out", () => {
    const allowed = STAFF_ROLES.filter((role) => canExportDisputeSheet([role]));
    expect(allowed.length).toBeGreaterThan(0);
    expect(allowed.length).toBeLessThan(STAFF_ROLES.length);
  });

  it.each(STAFF_ROLES)(
    "opens to a %s exactly when the rule allows that live role",
    async (role) => {
      const allowed = canExportDisputeSheet([role]);
      const claimed = allowed ? "crew" : "owner";
      const { orderId, page } = await openAs(role, claimed);
      if (allowed) {
        const tree = (await page()) as Element;
        expect(tree.type).toBe(SheetDocument);
        expect(steps.log).toEqual(["read", "record"]);
      } else {
        expect(await redirectedTo(page)).toBe(
          noticeUrl(shopPath(ctx.shop.slug, "orders", orderId), "dispute-not-authorized"),
        );
        expect(steps.log).toEqual([]);
        expect(recordDisputeSheetOpened).not.toHaveBeenCalled();
      }
    },
  );
});
