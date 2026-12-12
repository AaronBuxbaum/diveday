import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { reviewNitroxCertification } from "@/db/gear/nitrox";
import { cards, peopleWithRemoved } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { reviewCertification, reviewSpecialtyCertification } from "./card-review";

const ctx = fileScopedShopContext();

async function pendingCards() {
  const { db, shop } = ctx;
  const [diver] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Una Reviewed", email: "una-reviewed@example.com" })
    .returning();
  if (!diver) throw new Error("diver insert failed");
  const base = { shopId: shop.id, personId: diver.id, agency: "padi" as const };
  const [level, specialty, nitrox] = await db
    .insert(cards)
    .values([
      { ...base, kind: "level", level: "open_water", identifier: "UR-L" },
      { ...base, kind: "specialty", specialty: "deep", identifier: "UR-S" },
      { ...base, kind: "nitrox", identifier: "UR-N" },
    ])
    .returning();
  if (!level || !specialty || !nitrox) throw new Error("card insert failed");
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

    expect(await reviewCertification(db, { ...asDiver, certificationId: level.id })).toEqual({
      ok: false,
      reason: "staff_not_found",
    });
    expect(
      await reviewSpecialtyCertification(db, { ...asDiver, certificationId: specialty.id }),
    ).toEqual({ ok: false, reason: "staff_not_found" });
    expect(await reviewNitroxCertification(db, { ...asDiver, certificationId: nitrox.id })).toEqual(
      { ok: false, reason: "staff_not_found" },
    );
    for (const card of [level, specialty, nitrox]) expect(await statusOf(card.id)).toBe("pending");
  });
});
