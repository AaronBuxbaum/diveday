import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cards } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { insertCard, insertPerson } from "@/test/rows";
import { reviewCard } from "./card-review";

const ctx = fileScopedShopContext();

async function pendingCards() {
  const { db, shop } = ctx;
  const diver = await insertPerson(db, shop.id, {
    fullName: "Una Reviewed",
    email: "una-reviewed@example.com",
  });
  const base = { shopId: shop.id, personId: diver.id, agency: "padi" as const };
  const level = await insertCard(db, {
    ...base,
    kind: "level",
    level: "open_water",
    identifier: "UR-L",
  });
  const specialty = await insertCard(db, {
    ...base,
    kind: "specialty",
    specialty: "deep",
    identifier: "UR-S",
  });
  const nitrox = await insertCard(db, { ...base, kind: "nitrox", identifier: "UR-N" });
  return { db, shop, diver, level, specialty, nitrox };
}

async function statusOf(id: string) {
  const [row] = await ctx.db.select({ status: cards.status }).from(cards).where(eq(cards.id, id));
  return row?.status;
}

describe("a card review names a staffer who can review", () => {
  it("refuses a reviewer who is not staff, and verifies nothing", async () => {
    const { db, shop, diver, level, specialty, nitrox } = await pendingCards();
    const asDiver = { shopId: shop.id, status: "verified", reviewedByPersonId: diver.id } as const;

    expect(await reviewCard(db, { kind: "level", ...asDiver, certificationId: level.id })).toEqual({
      ok: false,
      reason: "staff_not_found",
    });
    expect(
      await reviewCard(db, { kind: "specialty", ...asDiver, certificationId: specialty.id }),
    ).toEqual({ ok: false, reason: "staff_not_found" });
    expect(
      await reviewCard(db, { kind: "nitrox", ...asDiver, certificationId: nitrox.id }),
    ).toEqual({ ok: false, reason: "staff_not_found" });
    for (const card of [level, specialty, nitrox]) expect(await statusOf(card.id)).toBe("pending");
  });
});
