import { and, eq, isNull } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { getOrder } from "@/db/money/orders";
import { gearReservations, orders, shops } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import type { ShopWaiverStanding } from "@/lib/waivers/waivers";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { SheetDocument } from "../../../print/_components/SheetDocument";
import { GearReturnPane } from "../../../trips/[id]/prep/_components/GearReturnPane";
import { CounterRentalWaiverLine } from "../../_components/CounterRentalWaiverLine";
import { RentalSlip } from "../../_components/RentalSlip";
import { checkOutCounterRentalAction } from "../actions";
import { RentalTicketPayment } from "./_components/RentalTicketPayment";
import { TankGasCorrections } from "./_components/TankGas";

const ctx = fileScopedShopContext();

vi.mock("next/headers", () => nextHeadersStub());
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("@/features/gear/counter-rental-reads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/gear/counter-rental-reads")>();
  return {
    ...actual,
    counterRentalWaiverStandings: vi.fn(actual.counterRentalWaiverStandings),
  };
});

const { counterRentalWaiverStandings } = await import("@/features/gear/counter-rental-reads");
const { CounterRentalTicketPageBody } = await import("./page-body");

type Props = Record<string, unknown> & { children?: unknown };
type Element = ReactElement<Props>;

const TERMS = "Gear comes back rinsed. Lost gear is billed at the counter.";
const MONEY_KEY = /cents|amount|money|payment|price|total|currency/i;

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

function elementsOf(node: unknown, type: unknown): Element[] {
  return everyElement(node).filter((element) => element.type === type);
}

function without(node: unknown, type: unknown): unknown {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((child) => without(child, type));
  if (!("type" in node && "props" in node)) return node;
  const element = node as Element;
  if (element.type === type) return null;
  const props = Object.fromEntries(
    Object.entries(element.props ?? {}).map(([key, value]) => [key, without(value, type)]),
  );
  return { ...element, props };
}

function translatorsNamed(node: unknown): unknown {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(translatorsNamed);
  if (!("type" in node && "props" in node)) return node;
  const element = node as Element;
  const props = Object.fromEntries(
    Object.entries(element.props ?? {}).map(([key, value]) => [
      key,
      key === "t" && typeof value === "function" ? "translator" : translatorsNamed(value),
    ]),
  );
  return { ...element, props };
}

function keysIn(value: unknown, seen = new Set<unknown>(), found: string[] = []): string[] {
  if (value === null || typeof value !== "object" || seen.has(value)) return found;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) keysIn(item, seen, found);
    return found;
  }
  for (const [key, inner] of Object.entries(value)) {
    found.push(key);
    keysIn(inner, seen, found);
  }
  return found;
}

function stringsIn(value: unknown, seen = new Set<unknown>(), found: string[] = []): string[] {
  if (typeof value === "string") {
    found.push(value);
    return found;
  }
  if (value === null || typeof value !== "object" || seen.has(value)) return found;
  seen.add(value);
  for (const inner of Object.values(value)) stringsIn(inner, seen, found);
  return found;
}

async function seededTicket() {
  const { db } = ctx;
  await db.update(shops).set({ rentalTerms: TERMS }).where(eq(shops.id, ctx.shop.id));
  const shop = await getShopById(db, ctx.shop.id);
  if (!shop) throw new Error("demo shop missing");
  const [reservation] = await db
    .select({ id: gearReservations.id, personId: gearReservations.personId })
    .from(gearReservations)
    .where(
      and(
        eq(gearReservations.shopId, shop.id),
        isNull(gearReservations.bookingId),
        isNull(gearReservations.releasedAt),
      ),
    )
    .limit(1);
  if (!reservation?.personId) throw new Error("seeded counter rental missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const surface = {
    db,
    shop,
    clock: shopClock(shop),
    session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
  };
  const render = () =>
    CounterRentalTicketPageBody({
      surface,
      params: { shopSlug: shop.slug, ticketId: reservation.id },
      searchParams: {},
    });
  const linkOrder = async () => {
    const [row] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: reservation.personId ?? "",
        createdByPersonId: owner,
        currency: "usd",
        totalCents: 2400,
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_counter_ticket",
        stripeInvoiceId: "in_counter_ticket",
      })
      .returning({ id: orders.id });
    const orderId = row?.id;
    if (!orderId) throw new Error("order insert failed");
    await db
      .update(gearReservations)
      .set({ orderId })
      .where(
        and(
          eq(gearReservations.shopId, shop.id),
          eq(gearReservations.personId, reservation.personId ?? ""),
        ),
      );
    return orderId;
  };
  const checkOut = () =>
    db
      .update(gearReservations)
      .set({ checkedOutAt: new Date() })
      .where(
        and(
          eq(gearReservations.shopId, shop.id),
          eq(gearReservations.personId, reservation.personId ?? ""),
          isNull(gearReservations.bookingId),
        ),
      );
  return {
    db,
    shop,
    personId: reservation.personId,
    ticketId: reservation.id,
    render,
    linkOrder,
    checkOut,
  };
}

describe("the counter-rental ticket", () => {
  it("ends with the shared terms and received-by foot, and reads money only from the order", async () => {
    const ticket = await seededTicket();
    const unbilled = await ticket.render();
    expect(elementsOf(unbilled, RentalTicketPayment)).toEqual([]);

    const orderId = await ticket.linkOrder();
    const read = await getOrder(ticket.db, ticket.shop.id, orderId);
    if (!read) throw new Error("linked order unreadable");
    const page = await ticket.render();
    expect(page.type).toBe(SheetDocument);
    const slips = elementsOf(page, RentalSlip);
    expect(slips).toHaveLength(1);
    const [slip] = slips;
    expect(slip?.props.terms).toBe(TERMS);
    expect(slip?.props.shop).toBe(ticket.shop);
    expect(elementsOf(page.props.children, RentalSlip)).toEqual(slips);
    const payments = elementsOf(slip?.props.children, RentalTicketPayment);
    expect(payments).toHaveLength(1);
    expect(elementsOf(page, RentalTicketPayment)).toEqual(payments);
    expect(payments[0]?.props.order).toEqual(read.order);
    expect(payments[0]?.props.lineItems).toEqual(read.lineItems);

    const rest = without(page, RentalTicketPayment);
    const handed = everyElement(rest).map((element) => element.props);
    const moneyKeys = keysIn(handed, new Set([ticket.shop])).filter((key) => MONEY_KEY.test(key));
    expect(moneyKeys).toEqual([]);
    const symbol = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: read.order.currency,
    })
      .formatToParts(1)
      .find((part) => part.type === "currency")?.value;
    expect(symbol).toBeTruthy();
    expect(
      stringsIn(handed, new Set([ticket.shop])).filter((text) => text.includes(symbol ?? "")),
    ).toEqual([]);
  });

  it("says the person's waiver on screen only, with the send beside it", async () => {
    const ticket = await seededTicket();
    const standings: ShopWaiverStanding[] = [
      { state: "none" },
      { state: "lapsed", signedAt: new Date("2025-01-01T00:00:00Z") },
      { state: "medical_review", at: new Date("2026-12-01T00:00:00Z") },
    ];
    const pages = [];
    for (const standing of standings) {
      vi.mocked(counterRentalWaiverStandings).mockResolvedValueOnce(
        new Map([[ticket.personId ?? "", standing]]),
      );
      const page = await ticket.render();
      const lines = elementsOf(page, CounterRentalWaiverLine);
      expect(lines).toHaveLength(1);
      expect(elementsOf(page.props.screen, CounterRentalWaiverLine)).toEqual(lines);
      expect(elementsOf(page.props.children, CounterRentalWaiverLine)).toEqual([]);
      expect(lines[0]?.props).toMatchObject({
        status: standing,
        personId: ticket.personId,
        ticketId: ticket.ticketId,
        shopSlug: ticket.shop.slug,
      });
      pages.push(translatorsNamed(without(page, CounterRentalWaiverLine)));
    }
    vi.mocked(counterRentalWaiverStandings).mockResolvedValueOnce(new Map());
    pages.push(translatorsNamed(without(await ticket.render(), CounterRentalWaiverLine)));
    for (const page of pages.slice(1)) expect(page).toEqual(pages[0]);
  });

  it("is a sheet with the counter's acts above it, and no screen-vs-print fork", async () => {
    const ticket = await seededTicket();
    const onWall = await ticket.render();
    await ticket.checkOut();
    const out = await ticket.render();
    for (const page of [onWall, out]) {
      expect(page.type).toBe(SheetDocument);
      expect(page.props.autoPrint).toBe(false);
      expect(elementsOf(page.props.screen, TankGasCorrections)).toHaveLength(1);
      for (const act of [TankGasCorrections, GearReturnPane]) {
        expect(elementsOf(page.props.children, act)).toEqual([]);
      }
      const classes = everyElement(page).flatMap((element) =>
        typeof element.props.className === "string" ? [element.props.className] : [],
      );
      expect(classes.length).toBeGreaterThan(0);
      expect(classes.filter((name) => name.includes("print:"))).toEqual([]);
      const named = everyElement(page).map((element) =>
        typeof element.type === "function" ? element.type.name : String(element.type),
      );
      expect(named).toContain("RentalSlip");
      expect(named.filter((name) => /^(StaffPage|EyebrowWayUp|PrintButton)$/.test(name))).toEqual(
        [],
      );
    }
    const handOver = (page: unknown) =>
      elementsOf(page, "form").filter((form) => form.props.action === checkOutCounterRentalAction);
    expect(handOver(onWall.props.screen)).toHaveLength(1);
    expect(handOver(onWall)).toHaveLength(1);
    expect(elementsOf(onWall, GearReturnPane)).toEqual([]);
    expect(elementsOf(out.props.screen, GearReturnPane)).toHaveLength(1);
    expect(elementsOf(out, GearReturnPane)).toHaveLength(1);
    expect(handOver(out)).toEqual([]);
  });
});
