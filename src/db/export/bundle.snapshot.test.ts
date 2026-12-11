import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { count, desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, interests, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import type { CsvValue, ExportTable } from "@/lib/records/export";
import { fileScopedShopContext } from "@/test/db";
import { loadDiverExportBundleInput, loadShopExportBundleInput } from ".";

const ctx = fileScopedShopContext({ history: true });

/**
 * **The whole export bundle, pinned** — the seeded shop's, and its three
 * busiest divers' own.
 *
 * `index.test.ts` and `diver-export.test.ts` assert what a bundle must
 * *contain*; this pins what it *is*, so a change to how the loaders are put
 * together (the read list in `./tables`, the per-file row builders in
 * `./shop-files` and `./diver-files`) cannot quietly change a
 * cell a shop or a diver is handed. A change that means to move the output
 * updates the snapshot in the same diff, where a reviewer sees which file moved.
 *
 * The seeded database is rebuilt every run, so three things in it are not
 * stable across runs and are normalized away before hashing: uuids (random),
 * instants (some are stamped by the database's own clock, which the frozen
 * test clock does not reach), digests computed over those two (a waiver's
 * integrity hash), and therefore the order of rows that tie on such an
 * instant and fall back to a uuid — each file's rows are sorted after
 * normalizing. What is pinned is every file, its note, its header, its row
 * count, and every other value in every cell. Row order is the other two
 * files' to assert, and they do.
 *
 * A snapshot holding 1.5 MB of normalized CSV would be unreviewable, so the
 * snapshot is one digest per file. On a mismatch the full normalized text of
 * both bundles is written under the OS temp directory (the path is in the
 * failure message) so the moved cells can be diffed.
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A digest over a row's own ids and instants (`waiver_records.integrity_hash`), as volatile as they are. */
const DIGEST = /\b[0-9a-f]{32,}\b/g;

function normalizeCell(value: CsvValue): string {
  if (value instanceof Date) return "<instant>";
  if (value === null) return "<null>";
  if (value === undefined) return "<undefined>";
  return `${typeof value}:${String(value).replace(UUID, "<uuid>").replace(DIGEST, "<digest>")}`;
}

type NormalizedFile = { file: string; text: string; digest: string };

function normalizeTables(tables: ExportTable[]): NormalizedFile[] {
  return tables.map((table) => {
    const rows = table.rows.map((row) => row.map(normalizeCell).join(" | ")).sort();
    const text = [
      `## ${table.file} (${table.rows.length} rows)`,
      `# ${table.note}`,
      table.header.join(" | "),
      ...rows,
    ].join("\n");
    const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
    return { file: table.file, text, digest };
  });
}

function photoLine(urls: string[]): string {
  const normalized = urls.map((url) => url.replace(UUID, "<uuid>")).sort();
  const digest = createHash("sha256").update(normalized.join("\n")).digest("hex").slice(0, 16);
  return `photos: ${urls.length} ${digest}`;
}

function digestLines(title: string, files: NormalizedFile[], tables: ExportTable[]): string[] {
  return [
    title,
    ...files.map(
      (file, index) =>
        `${file.file} ${tables[index]?.rows.length} rows ${file.digest} [${tables[index]?.header.join(",")}]`,
    ),
  ];
}

function dumpOnMismatch(name: string, files: NormalizedFile[]): string {
  const dir = path.join(tmpdir(), "diveday-export-snapshot");
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${name}.txt`);
  writeFileSync(target, files.map((file) => file.text).join("\n\n"));
  return target;
}

describe("the export bundle, pinned", () => {
  it("pins the seeded shop's whole bundle", async () => {
    const { db, shop } = ctx;
    const input = await loadShopExportBundleInput(db, shop.id);
    if (!input) throw new Error("seeded shop failed to load");
    const files = normalizeTables(input.tables);
    const dumped = dumpOnMismatch("shop", files);
    const lines = [
      ...digestLines(
        `shop ${input.shopName} (${input.shopSlug}) ${input.timezone}`,
        files,
        input.tables,
      ),
      photoLine(input.photoUrls),
    ];
    await expect(
      `${lines.join("\n")}\n`,
      `normalized bundle written to ${dumped}`,
    ).toMatchFileSnapshot("./__snapshots__/bundle.shop.snap");
  });

  it("pins three seeded divers' own bundles", async () => {
    const { db, shop } = ctx;
    const busiest = await db
      .select({
        personId: peopleWithRemoved.id,
        fullName: peopleWithRemoved.fullName,
        seats: count(bookings.id),
      })
      .from(peopleWithRemoved)
      .innerJoin(bookings, eq(bookings.personId, peopleWithRemoved.id))
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .groupBy(peopleWithRemoved.id, peopleWithRemoved.fullName)
      .orderBy(desc(count(bookings.id)), peopleWithRemoved.fullName)
      .limit(3);
    expect(busiest).toHaveLength(3);

    const lines: string[] = [];
    const all: NormalizedFile[] = [];
    for (const diver of busiest) {
      const input = await loadDiverExportBundleInput(db, shop.id, diver.personId);
      if (!input) throw new Error(`seeded diver ${diver.fullName} failed to load`);
      const files = normalizeTables(input.tables);
      all.push(...files);
      lines.push(
        ...digestLines(
          `diver ${input.diverName} (${diver.seats} seats) at ${input.shopSlug} ${input.timezone}`,
          files,
          input.tables,
        ),
        photoLine(input.photoUrls),
        "",
      );
    }
    const dumped = dumpOnMismatch("divers", all);
    await expect(lines.join("\n"), `normalized bundles written to ${dumped}`).toMatchFileSnapshot(
      "./__snapshots__/bundle.divers.snap",
    );
  });

  // The seeded divers hold no interest, so the
  // person scope of `interests.csv` was never pinned. One diver who waited, joined
  // the last-minute list and asked for a date, beside a stranger's request
  // attached to the same departure that must not reach her bundle.
  it("pins a diver's own interests.csv: every scope she asked in, nobody else's row", async () => {
    const { db, shop } = ctx;
    const [diver] = await db
      .select({ id: peopleWithRemoved.id, email: peopleWithRemoved.email })
      .from(peopleWithRemoved)
      .innerJoin(bookings, eq(bookings.personId, peopleWithRemoved.id))
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .groupBy(peopleWithRemoved.id, peopleWithRemoved.email)
      .orderBy(desc(count(bookings.id)), peopleWithRemoved.fullName)
      .limit(1);
    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id))
      .orderBy(desc(tripsWithDeleted.startsAt))
      .limit(1);
    if (!diver || !trip) throw new Error("seeded diver or trip missing");
    const askedAt = new Date("2026-05-01T12:00:00Z");
    const [own, stranger] = await db
      .insert(interests)
      .values([
        {
          shopId: shop.id,
          scope: "date",
          askedBy: "diver",
          personId: diver.id,
          interest: "wrecks",
          email: diver.email,
          askedAt,
        },
        {
          shopId: shop.id,
          scope: "date",
          askedBy: "diver",
          interest: "reef",
          name: "Stranger Sam",
          email: "sam@example.com",
          askedAt,
        },
      ])
      .returning({ id: interests.id });
    if (!own || !stranger) throw new Error("date interests missing");
    await db.insert(interests).values([
      {
        shopId: shop.id,
        scope: "departure",
        askedBy: "diver",
        tripId: trip.id,
        personId: diver.id,
        partySize: 2,
        askedAt,
      },
      {
        shopId: shop.id,
        scope: "anytime",
        askedBy: "diver",
        personId: diver.id,
        availableFrom: "2026-06-01",
        askedAt,
        closedAt: askedAt,
        closedAs: "unsubscribed",
      },
      {
        shopId: shop.id,
        scope: "departure",
        askedBy: "diver",
        tripId: trip.id,
        parentInterestId: stranger.id,
        name: "Stranger Sam",
        email: "sam@example.com",
        partySize: 1,
        askedAt,
      },
    ]);

    const input = await loadDiverExportBundleInput(db, shop.id, diver.id);
    const table = input?.tables.find((candidate) => candidate.file === "interests.csv");
    if (!table) throw new Error("interests.csv missing");
    const [file] = normalizeTables([table]);
    expect(table.rows).toHaveLength(3);
    expect(table.header).not.toContain("closed_as");
    expect(file?.text).not.toContain("Stranger Sam");
    await expect(`${file?.text}\n`).toMatchFileSnapshot(
      "./__snapshots__/bundle.diver-interests.snap",
    );
  });
});
