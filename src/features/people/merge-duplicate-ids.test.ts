import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { peopleWithRemoved, personRoles } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { listDiverMergeDuplicateIds } from "./merge-duplicate-ids";

// One seeded database for the file and a rolled-back transaction per test.
const ctx = fileScopedShopContext();

async function divers(
  rows: { fullName: string; email?: string; phone?: string; dateOfBirth?: string }[],
) {
  const { db, shop } = ctx;
  const inserted = await db
    .insert(peopleWithRemoved)
    .values(rows.map((row) => ({ shopId: shop.id, ...row })))
    .returning({ id: peopleWithRemoved.id });
  await db
    .insert(personRoles)
    .values(inserted.map((row) => ({ personId: row.id, role: "diver" as const })));
  return inserted.map((row) => row.id);
}

describe("the roster's possible-duplicate badges", () => {
  it("never reads the seeded plus-tagged addresses as one family", async () => {
    const { db, shop } = ctx;
    const roster = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "diver")));
    expect(roster.length).toBeGreaterThan(20);
    const flagged = await listDiverMergeDuplicateIds(
      db,
      shop.id,
      roster.map((row) => row.id),
    );
    expect(flagged.length).toBeLessThan(10);
  });

  it("badges the same name and birth date, and never a namesake born on another day", async () => {
    const [father, again, son] = await divers([
      { fullName: "Tomás Okafor", dateOfBirth: "1988-03-14" },
      { fullName: "tomas okafor", dateOfBirth: "1988-03-14" },
      { fullName: "Tomás Okafor", dateOfBirth: "2014-07-01" },
    ]);
    const flagged = await listDiverMergeDuplicateIds(ctx.db, ctx.shop.id, [father, again, son]);
    expect(flagged).toEqual([father, again].sort());
  });

  it("badges a page row whose partner is on another page, and only the page's rows", async () => {
    const [mary, , ines] = await divers([
      { fullName: "Mary-Ann O’Brien", dateOfBirth: "1979-11-02" },
      { fullName: "mary ann o'brien", dateOfBirth: "1979-11-02" },
      { fullName: "Ines Calloway", email: " Ines@Example.org " },
      { fullName: "I. Calloway", email: "ines@example.org" },
      { fullName: "Kai Loa", phone: "+1 305 555 0199" },
    ]);
    expect(await listDiverMergeDuplicateIds(ctx.db, ctx.shop.id, [mary, ines])).toEqual(
      [mary, ines].sort(),
    );
    expect(await listDiverMergeDuplicateIds(ctx.db, ctx.shop.id, [])).toEqual([]);
  });

  it("badges a shared phone written two ways", async () => {
    const [left, right] = await divers([
      { fullName: "Rua Keen", phone: "+1 (305) 555-0177" },
      { fullName: "Sol Bright", phone: "13055550177" },
    ]);
    expect(await listDiverMergeDuplicateIds(ctx.db, ctx.shop.id, [left])).toEqual([left]);
    expect(right).toBeTruthy();
  });
});
