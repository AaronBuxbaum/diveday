import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { bookings, orders, personRoles } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import { can, STAFF_ROLES } from "@/lib/accounts/authz";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { everyElement } from "@/test/server-tree";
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
const steps = vi.hoisted((): { log: string[] } => ({ log: [] }));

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

import { getDisputeSheet, recordDisputeSheetOpened } from "@/features/money/dispute-sheet";
import { anElement } from "@/test/element-of";
import { signInAsPerson } from "@/test/harness";
import { insertRoles } from "@/test/rows";
import DisputeSheetPage from "./page";
import { DisputeSheetPageBody } from "./page-body";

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
  return { tree: anElement(tree), owner };
}

describe("the dispute sheet page", () => {
  it("gates on the export permission, then reads, then records the opening", async () => {
    const orderId = await seatOrder();
    const { owner } = await disputeSheet(orderId);
    expect(steps.log).toEqual(["read", "record"]);
    expect(vi.mocked(recordDisputeSheetOpened).mock.calls).toEqual([
      [ctx.db, { shopId: ctx.shop.id, orderId, actorPersonId: owner }],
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
  await insertRoles(ctx.db, viewer, role);
  await signInAsPerson(viewer, { claims: { roles: [claimed] } });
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
    const allowed = STAFF_ROLES.filter((role) => can([role], "exportDisputeSheet"));
    expect(allowed.length).toBeGreaterThan(0);
    expect(allowed.length).toBeLessThan(STAFF_ROLES.length);
  });

  it.each(STAFF_ROLES)(
    "opens to a %s exactly when the rule allows that live role",
    async (role) => {
      const allowed = can([role], "exportDisputeSheet");
      const claimed = allowed ? "crew" : "owner";
      const { orderId, page } = await openAs(role, claimed);
      if (allowed) {
        const tree = anElement(await page());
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
