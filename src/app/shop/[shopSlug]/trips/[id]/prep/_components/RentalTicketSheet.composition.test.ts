import { eq, sql } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { shops } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { staffTranslator } from "@/i18n/staff-messages";
import { PREP_SECTION_ID } from "@/lib/trips/element-id";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { RentalSlip } from "../../../../gear/_components/RentalSlip";
import { SheetDocument } from "../../../../print/_components/SheetDocument";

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
vi.mock("@/features/accounts/session", () => ({
  requireShopSurface: vi.fn(),
  requireStaffSession: vi.fn(),
}));

const { requireShopSurface } = await import("@/features/accounts/session");
const { RentalTicketSheet } = await import("./RentalTicketSheet");

type Props = Record<string, unknown> & { children?: unknown };
type Element = ReactElement<Props>;

const TERMS = "Gear comes back rinsed. Lost gear is billed at the counter.";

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

async function slip() {
  const { db } = ctx;
  await db.update(shops).set({ rentalTerms: TERMS }).where(eq(shops.id, ctx.shop.id));
  const shop = await getShopById(db, ctx.shop.id);
  if (!shop) throw new Error("demo shop missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(requireShopSurface).mockResolvedValue({
    db,
    shop,
    session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
  } as never);
  const rows = await db.execute<{ booking_id: string; trip_id: string }>(sql`
    select b.id as booking_id, b.trip_id from gear_reservations r
    join bookings b on b.id = r.booking_id
    where r.shop_id = ${shop.id} and b.status = 'booked'
    order by b.id limit 1`);
  const seat = rows.rows[0];
  if (!seat) throw new Error("the seed has no seat with gear set aside");
  const document = (await RentalTicketSheet({
    shopSlug: shop.slug,
    tripId: seat.trip_id,
    bookingId: seat.booking_id,
  })) as Element;
  return { document, tripId: seat.trip_id, shop };
}

describe("the rental slip's foot", () => {
  it("ends with the shared terms and received-by foot, and carries no money", async () => {
    const { document, shop } = await slip();
    const slips = everyElement(document).filter((element) => element.type === RentalSlip);
    expect(slips).toHaveLength(1);
    const props = (slips[0] as Element).props;
    expect(props.terms).toBe(TERMS);
    expect(props.shop).toBe(shop);
    expect((props.units as unknown[]).length).toBeGreaterThan(0);
    const { shop: _shop, t: _t, ...said } = props;
    expect(
      keysIn(said).filter((key) => /cents|amount|money|payment|price|total/i.test(key)),
    ).toEqual([]);
    const symbol = new Intl.NumberFormat("en-US", { style: "currency", currency: shop.currency })
      .formatToParts(1)
      .find((part) => part.type === "currency")?.value;
    expect(symbol).toBeTruthy();
    expect(JSON.stringify(said)).not.toContain(String(symbol));
    const types = everyElement(document).map((element) => element.type);
    expect(types).toEqual([SheetDocument, RentalSlip]);
  });
});

describe("the rental slip on paper", () => {
  it("is a sheet with the way back to the packing list, and no screen-vs-print fork", async () => {
    const { document, tripId, shop } = await slip();
    expect(document.type).toBe(SheetDocument);
    expect(document.props.backHref).toBe(
      `/shop/${shop.slug}/trips/${tripId}/prep#${PREP_SECTION_ID}`,
    );
    expect(document.props.backLabel).toBe(staffTranslator("en-US")("trips.clock.gear"));
    const classes = everyElement(document).map((element) => String(element.props.className ?? ""));
    expect(classes.filter((name) => name.includes("print:"))).toEqual([]);
    expect(everyElement(document).map((element) => element.type)).toEqual([
      SheetDocument,
      RentalSlip,
    ]);
  });
});
