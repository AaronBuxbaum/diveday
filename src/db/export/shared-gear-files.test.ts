import { and, eq, ne } from "drizzle-orm";
import { expect, it } from "vitest";
import { gearItems, people, priorGearAssignments } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { loadDiverExportBundleInput, loadShopExportBundleInput } from ".";

const ctx = fileScopedShopContext();

function pastRentals(
  input: Awaited<ReturnType<typeof loadShopExportBundleInput | typeof loadDiverExportBundleInput>>,
) {
  const table = input?.tables.find(({ file }) => file === "prior_gear_assignments.csv");
  return table?.rows.map((row) =>
    Object.fromEntries(table.header.map((header, at) => [header, row[at]])),
  );
}

it("carries an imported past rental in the shop's bundle and in that diver's alone", async () => {
  const { db, shop } = ctx;
  const [renter, other] = await db
    .select({ id: people.id })
    .from(people)
    .where(eq(people.shopId, shop.id))
    .limit(2);
  const [unit] = await db
    .select({ id: gearItems.id, label: gearItems.label })
    .from(gearItems)
    .where(and(eq(gearItems.shopId, shop.id), ne(gearItems.label, "")))
    .limit(1);
  if (!renter || !other || !unit) throw new Error("seed has no two people and a unit");
  await db.insert(priorGearAssignments).values({
    shopId: shop.id,
    personId: renter.id,
    gearItemId: unit.id,
    assignedFrom: "2025-06-01",
    assignedUntil: "2025-06-05",
    statusLabel: "returned",
    sourceReference: "R-1",
    note: "Shared with a friend",
    dedupeKey: "R-1",
    importedAt: nowDate(),
  });

  expect(pastRentals(await loadShopExportBundleInput(db, shop.id))).toEqual([
    expect.objectContaining({
      person_id: renter.id,
      gear_item_label: unit.label,
      assigned_from: "2025-06-01",
      source_reference: "R-1",
      note: "Shared with a friend",
    }),
  ]);

  const own = pastRentals(await loadDiverExportBundleInput(db, shop.id, renter.id));
  expect(own).toEqual([
    expect.objectContaining({ gear_item_label: unit.label, status_label: "returned" }),
  ]);
  expect(own?.[0]).not.toHaveProperty("note");
  expect(pastRentals(await loadDiverExportBundleInput(db, shop.id, other.id))).toEqual([]);
});
