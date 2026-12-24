import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { schemaTablesWhere } from "@/test/schema-tables";
import {
  EXCLUDED_COLUMNS,
  SHOP_SCOPED,
} from "@/test/substrate-fixtures/db/export-column-exclusions.test-support";
import { loadShopExportBundleInput } from ".";

const ctx = fileScopedShopContext();

describe("schema coverage", () => {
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

    const undecided: Record<string, string[]> = {};
    for (const [name, table] of schemaTablesWhere((facts) => facts.export === "file")) {
      const missing = Object.values(getTableColumns(table))
        .map((column) => column.name)
        .filter((column) => !exportedColumns.has(column))
        .filter((column) => column !== SHOP_SCOPED)
        .filter((column) => !(EXCLUDED_COLUMNS[name] ?? []).includes(column));
      if (missing.length > 0) undecided[name] = missing;
    }
    expect(undecided).toEqual({});
  });
});
