import { and, asc, eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { bookings, orders } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { routeSource } from "@/test/route-source";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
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

const PAGE = routeSource(import.meta.dirname, "page.tsx")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");

type Props = Record<string, unknown> & { children?: unknown };
type Element = ReactElement<Props>;

function everyElement(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyElement(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as Element;
    found.push(element);
    for (const value of Object.values(element.props ?? {})) everyElement(value, found);
  }
  return found;
}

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
    expect(PAGE).toContain(
      'allow: canPersonExportDisputeSheet,\n  refusal: ({ id }) => ({ notice: "dispute-not-authorized", landing: ["orders", id] }),',
    );
    expect(PAGE).toContain("export default staffPage(DisputeSheetPageBody, {");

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
