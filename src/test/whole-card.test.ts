import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cards, personRoles } from "@/db/schema";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { wholeCard } from "@/test/whole-card";

const ctx = fileScopedShopContext();

async function cardFor(personId: string, issuedByShopAt: Date | null) {
  const { db, shop } = ctx;
  const [card] = await db
    .insert(cards)
    .values(
      wholeCard({
        shopId: shop.id,
        personId,
        kind: "nitrox",
        agency: "padi",
        identifier: `NX-${issuedByShopAt ? "issued" : "reviewed"}-${personId.slice(0, 8)}`,
        status: "verified",
        issuedByShopAt,
      }),
    )
    .returning();
  if (!card) throw new Error("card insert returned no row");
  return card;
}

describe("wholeCard", () => {
  it("has a staff member other than the cardholder review and issue the card", async () => {
    const owner = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
    const card = await cardFor(owner, null);
    const issued = await cardFor(owner, new Date("2026-10-01T00:00:00Z"));
    expect(card.reviewedByPersonId).not.toBe(owner);
    expect(issued.issuedByPersonId).toBe(card.reviewedByPersonId);
    const roles = await ctx.db
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(eq(personRoles.personId, card.reviewedByPersonId ?? ""));
    expect(roles.some(({ role }) => STAFF_ROLES.includes(role))).toBe(true);
  });
});
