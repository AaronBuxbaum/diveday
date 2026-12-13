import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { schemaTableNames } from "@/test/schema-tables";
import {
  EXCLUDED_COLUMNS,
  SHOP_SCOPED,
} from "@/test/substrate-fixtures/db/export-column-exclusions.test-support";
import { EXCLUDED_TABLES } from "@/test/substrate-fixtures/db/export-table-classification.test-support";
import { EXPORTED_TABLES } from "@/test/substrate-fixtures/db/export-test-fixtures";
import { loadShopExportBundleInput } from ".";

/** Tables whose data rides inside another file rather than its own CSV. */
const FOLDED_TABLES = [
  "person_roles", // people.csv / trip_assignments.csv `roles`
  "booking_referrals", // bookings.csv `referred_by_booking_id`
  "review_replies", // trip_reviews.csv `shop_reply`, the one live reply per review
  "package_gifts", // dive_package_entitlements.csv: recipient `person_id` beside `order_id`
  "dive_not_made_events", // activity_events.csv: a `dive_not_made` line with who and when
];

const ctx = fileScopedShopContext();

describe("schema coverage", () => {
  it("forces every schema table to be exported, folded, or deliberately excluded", () => {
    const tableNames = schemaTableNames();
    expect(tableNames.length).toBeGreaterThan(20);

    const decided = new Set([...EXPORTED_TABLES, ...FOLDED_TABLES, ...EXCLUDED_TABLES]);
    const undecided = tableNames.filter((name) => !decided.has(name));
    // A new table must land in one of the three lists above — and in the
    // loader or the README's "not included" list to match.
    expect(undecided).toEqual([]);

    // And the lists must not carry stale names a rename would orphan.
    const actual = new Set(tableNames);
    expect([...decided].filter((name) => !actual.has(name))).toEqual([]);
  });

  it("forces every column of an exported table to be exported or deliberately excluded", async () => {
    // Deliberately *not* `{ history: true }`. This assertion only reads
    // `table.header`, and every header in loadShopExportBundleInput is a static
    // literal emitted whether or not the table has rows — so the back-filled
    // reporting history buys it nothing. It costs a lot, though: the history
    // path skips the template snapshot and pays a full migrate-and-seed, which
    // pushed this test over its 20s budget under full-suite parallelism while
    // passing in isolation. The sibling dataset test below still asks for
    // history, because it genuinely asserts on rows.
    const { db, shop } = ctx;
    const input = await loadShopExportBundleInput(db, shop.id);
    if (!input) throw new Error("seeded shop failed to load");

    // A column counts as exported if it appears in *any* file's header — some
    // ride in a rollup (contacts.csv) rather than their own table's CSV.
    const exportedColumns = new Set(input.tables.flatMap((table) => table.header));
    const exportedTables = new Set(EXPORTED_TABLES);

    const undecided: Record<string, string[]> = {};
    for (const value of Object.values(schema)) {
      let name: string;
      try {
        name = getTableName(value as Parameters<typeof getTableName>[0]);
      } catch {
        continue;
      }
      if (!exportedTables.has(name)) continue;
      const missing = Object.values(getTableColumns(value as Parameters<typeof getTableColumns>[0]))
        .map((column) => column.name)
        .filter((column) => !exportedColumns.has(column))
        .filter((column) => column !== SHOP_SCOPED)
        .filter((column) => !(EXCLUDED_COLUMNS[name] ?? []).includes(column));
      if (missing.length > 0) undecided[name] = missing;
    }
    expect(undecided).toEqual({});
  });
});
