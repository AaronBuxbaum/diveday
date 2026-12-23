import { and, eq } from "drizzle-orm";
import QRCode from "qrcode";
import { describe, expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { onlyDrawn } from "@/test/element-of";
import { everyElement } from "@/test/server-tree";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { SheetCode } from "../../../print/_components/SheetCode";

const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";
import { PaperPassSheet } from "./PaperPassSheet";

const mm = (token: string) => {
  const paper = token.match(/\[([\d.]+)mm\]$/);
  if (paper) return Number(paper[1]);
  const step = token.match(/-(\d+(?:\.\d+)?)$/);
  if (!step) throw new Error(`not a spacing class: ${token}`);
  return ((Number(step[1]) * 0.25 * 13) / 96) * 25.4;
};

async function passRow(receipt: boolean) {
  const { db, shop } = ctx;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(owner);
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
  const row = firstRow(rows, "a row holding the code");
  const code = onlyDrawn(row.props.children, SheetCode);
  const width = Number(code.props.size);
  const value = String(code.props.value);
  const owed = (4 * width) / QRCode.create(value).modules.size;
  const gaps = String(row.props.className)
    .split(/\s+/)
    .filter((token) => /^gap-/.test(token));
  expect(gaps).toHaveLength(1);
  return { gap: mm(firstRow(gaps, "a gap class")), owed, className: String(row.props.className) };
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
