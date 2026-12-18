import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { labelMapProblems } from "./check-label-maps.mjs";
import { messageKeyMaps } from "./label-map-source.mjs";
import { withoutComments } from "./source-tree.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const MAP = "const LINE_KEYS: Record<LineCode, StaffMessageKey> = { a: 'x.a' };";
const ROW = '  {\n    module: "activity-labels.ts",\n    map: "LINE_KEYS",\n    rows: [],\n  },\n';
const table = (rows) => [["src/i18n/label-maps.test.ts", `const CASES = [\n${rows}];\n`]];
const modules = (...sources) => sources.map((source) => ["activity-labels.ts", source]);

describe("labelMapProblems", () => {
  it("leaves a map with its one row alone, and a Record that is not a message-key map", () => {
    const other = "const TONES: Record<Status, BadgeTone> = {};";
    expect(labelMapProblems({ modules: modules(`${MAP}\n${other}`), tables: table(ROW) })).toEqual(
      [],
    );
  });

  it("refuses a map with no row", () => {
    const extra = "const NEW_KEYS: Record<Exclude<Code, 'none'>, DiverMessageKey> = {};";
    expect(labelMapProblems({ modules: modules(`${MAP}\n${extra}`), tables: table(ROW) })).toEqual([
      "activity-labels.ts NEW_KEYS has no row in the label-maps table; add one that renders every code",
    ]);
  });

  it("refuses a row whose map was renamed or deleted, naming its line", () => {
    const renamed = "const LINE_LABEL_KEYS: Record<LineCode, StaffMessageKey> = {};";
    const found = labelMapProblems({ modules: modules(renamed), tables: table(ROW) });
    expect(found).toContain(
      "src/i18n/label-maps.test.ts:3: activity-labels.ts LINE_KEYS names no map in the source; delete the row",
    );
  });

  it("refuses a fixture list the table no longer spreads, and leaves a spread one", () => {
    const fixture = [
      "src/i18n/label-maps-gear-test-fixtures.ts",
      `export const GEAR_LABEL_MAP_CASES = [\n${ROW}];\n`,
    ];
    const tableWith = (body) => [["src/i18n/label-maps.test.ts", `const CASES = [\n${body}];\n`]];
    expect(
      labelMapProblems({ modules: modules(MAP), tables: [...tableWith(""), fixture] }),
    ).toEqual([
      "src/i18n/label-maps-gear-test-fixtures.ts: GEAR_LABEL_MAP_CASES is not spread into CASES in label-maps.test.ts, so its rows render nowhere",
    ]);
    const outside = [
      [
        "src/i18n/label-maps.test.ts",
        "const CASES = [\n];\nconst spare = [...GEAR_LABEL_MAP_CASES];\n",
      ],
      fixture,
    ];
    expect(labelMapProblems({ modules: modules(MAP), tables: outside })).toHaveLength(1);
    expect(
      labelMapProblems({
        modules: modules(MAP),
        tables: [...tableWith("  ...GEAR_LABEL_MAP_CASES,\n"), fixture],
      }),
    ).toEqual([]);
  });

  it("refuses a second row for one map", () => {
    expect(labelMapProblems({ modules: modules(MAP), tables: table(ROW + ROW) })).toEqual([
      "src/i18n/label-maps.test.ts:8: activity-labels.ts LINE_KEYS has a second row",
    ]);
  });

  it("refuses a row it cannot read rather than passing on it", () => {
    const spread = '  {\n    module: MODULE,\n    map: "LINE_KEYS",\n  },\n';
    expect(labelMapProblems({ modules: modules(MAP), tables: table(ROW + spread) })[0]).toMatch(
      /2 `module:` keys but 1 literal/,
    );
  });

  it("refuses a scan that found nothing, on either side", () => {
    expect(labelMapProblems({ modules: [], tables: [] })).toEqual([
      "the scan found no message-key map at all",
      "the table files hold no row at all",
    ]);
  });

  it("reads neither a map nor a row that is only in a comment", () => {
    const commented = `// ${MAP}\n${MAP}`;
    const rows = `/*\n${ROW}*/\n${ROW}`;
    expect(labelMapProblems({ modules: modules(commented), tables: table(rows) })).toEqual([]);
  });
});

describe("messageKeyMaps on the maps that keep the scan honest", () => {
  it("finds a private map and the nested-generic one", async () => {
    const read = async (file) =>
      withoutComments(await readFile(path.join(ROOT, "src/i18n", file), "utf8"));
    expect(messageKeyMaps(await read("readiness-summary-labels.ts"))).toContain(
      "CHECKLIST_DETAIL_KEYS",
    );
    expect(messageKeyMaps(await read("thread-labels.ts"))).toContain("THREAD_STEP_STATE_KEYS");
  });
});
