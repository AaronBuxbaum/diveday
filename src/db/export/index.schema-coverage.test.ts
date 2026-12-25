import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  columnsLeftOutOfExport,
  exportFilesByTable,
  schemaTablesWhere,
} from "@/test/schema-tables";
import { loadShopExportBundleInput } from ".";

const ctx = fileScopedShopContext();

describe("schema coverage", () => {
  it("finds every column of an exported table in its own file, or excluded with a reason", async () => {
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

    const headers = new Map(input.tables.map(({ file, header }) => [file, header]));
    const filesOf = exportFilesByTable();
    const leftOut = columnsLeftOutOfExport();
    const undecided: Record<string, string[]> = {};
    for (const [name, table] of schemaTablesWhere((facts) => facts.export === "file")) {
      const files = filesOf.get(name) ?? [];
      expect(files.filter((file) => !headers.has(file))).toEqual([]);
      const exportedColumns = new Set(files.flatMap((file) => headers.get(file) ?? []));
      const missing = Object.values(getTableColumns(table))
        .map((column) => column.name)
        .filter((column) => !exportedColumns.has(column))
        .filter((column) => column !== "shop_id")
        .filter((column) => !leftOut.get(name)?.has(column));
      if (missing.length > 0) undecided[name] = missing;
    }
    expect(undecided).toEqual({});
  });

  it("leaves a column out of its table's own file when the facts say so", async () => {
    const { db, shop } = ctx;
    const input = await loadShopExportBundleInput(db, shop.id);
    if (!input) throw new Error("seeded shop failed to load");
    const headers = new Map(input.tables.map(({ file, header }) => [file, header]));
    const filesOf = exportFilesByTable();
    const shipped = [...columnsLeftOutOfExport()].flatMap(([table, columns]) =>
      (filesOf.get(table) ?? [])
        .flatMap((file) => headers.get(file) ?? [])
        .filter((column) => columns.has(column))
        .map((column) => `${table}.${column}`),
    );
    expect(shipped).toEqual([]);
  });
});
