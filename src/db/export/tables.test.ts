import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { shopTextTranslations } from "@/db/schema";
import { seededShopContext } from "@/test/db";
import { readScoped } from "./scoped-read";
import { buildExportTables, EXPORT_TABLES, type ExportTableRead } from "./tables";

describe("the export table list", () => {
  it("declares a total order for every table except the two the loader reorders", () => {
    const reads: Record<string, ExportTableRead> = EXPORT_TABLES;
    const unordered = Object.entries(reads)
      .filter(([, entry]) => entry.order.length === 0)
      .map(([key]) => key)
      .sort();
    // `buddyTeamMembers` is put in team order after the read.
    expect(unordered).toEqual(["buddyTeamMembers", "tripRequirements"]);
  });

  it("reads one field's translations in locale order, whatever order they were written in", async () => {
    const { db, shop } = await seededShopContext();
    const subject = {
      shopId: shop.id,
      subjectKind: "trip",
      subjectId: randomUUID(),
      field: "title",
    };
    // Written out of locale order, so a read that only orders by subject and
    // field would hand them back as they were inserted.
    for (const locale of ["fr-FR", "de-DE", "es-ES"]) {
      await db
        .insert(shopTextTranslations)
        .values({ ...subject, locale, text: locale, sourceDigest: "digest" });
    }
    const rows = await readScoped(db, "shopTextTranslations", { kind: "shop", shopId: shop.id });
    expect(
      rows.filter((row) => row.subjectId === subject.subjectId).map((row) => row.locale),
    ).toEqual(["de-DE", "es-ES", "fr-FR"]);
  });

  it("builds a bundle's files in list order, each from its own row builder", () => {
    const tables = buildExportTables(
      [
        { file: "b.csv", header: ["n"], rows: (ctx: { n: number }) => [[ctx.n]], note: "B" },
        { file: "a.csv", header: ["twice"], rows: (ctx) => [[ctx.n * 2]], note: "A" },
      ],
      { n: 21 },
    );
    expect(tables).toEqual([
      { file: "b.csv", header: ["n"], rows: [[21]], note: "B" },
      { file: "a.csv", header: ["twice"], rows: [[42]], note: "A" },
    ]);
  });
});
