import { and, eq } from "drizzle-orm";
import QRCode from "qrcode";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { bookings } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { SheetCode } from "../../../print/_components/SheetCode";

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
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", async () => {
  const base = await (await import("@/test/staff-session")).sessionMockOverStaffSession();
  const requireShopSurface = vi.fn(async (shopSlug: string) => ({
    ...(await base.requireShopSurface(shopSlug)),
    shop: ctx.shop,
  }));
  return { ...base, requireShopSurface };
});

const { getDb } = await import("@/db/client");
const { requireStaffSession } = await import("@/features/accounts/session");
const { PaperPassSheet } = await import("./PaperPassSheet");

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

const mm = (token: string) => {
  const paper = token.match(/\[([\d.]+)mm\]$/);
  if (paper) return Number(paper[1]);
  const step = token.match(/-(\d+(?:\.\d+)?)$/);
  if (!step) throw new Error(`not a spacing class: ${token}`);
  return ((Number(step[1]) * 0.25 * 13) / 96) * 25.4;
};

async function passRow(receipt: boolean) {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
  );
  const [seat] = await db
    .select({ bookingId: bookings.id, tripId: bookings.tripId })
    .from(bookings)
    .where(and(eq(bookings.shopId, shop.id), eq(bookings.status, "booked")))
    .orderBy(bookings.id)
    .limit(1);
  if (!seat) throw new Error("the seed has no booked seat");
  const sheet = await PaperPassSheet({
    shopSlug: shop.slug,
    tripId: seat.tripId,
    bookingId: seat.bookingId,
    receipt,
  });
  const rows = everyElement(sheet).filter((element) => {
    const children = element.props.children;
    return Array.isArray(children) && children.some((child) => child?.type === SheetCode);
  });
  expect(rows).toHaveLength(1);
  const row = rows[0] as Element;
  const [code] = (row.props.children as Element[]).filter((child) => child?.type === SheetCode);
  const width = Number(code?.props.size);
  const value = String(code?.props.value);
  const owed = (4 * width) / QRCode.create(value).modules.size;
  const gaps = String(row.props.className)
    .split(/\s+/)
    .filter((token) => /^gap-/.test(token));
  expect(gaps).toHaveLength(1);
  return { gap: mm(gaps[0] as string), owed, className: String(row.props.className) };
}

describe("the paper each call site keeps clear of its code", () => {
  it("keeps the pass's words four modules beside its code", async () => {
    const card = await passRow(false);
    expect(card.className).toContain("items-center");
    expect(card.gap).toBeGreaterThanOrEqual(card.owed);
    const roll = await passRow(true);
    expect(roll.className).toContain("flex-col");
    expect(roll.gap).toBeGreaterThanOrEqual(roll.owed);
  });
});
