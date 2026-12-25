import path from "node:path";
import { describe, expect, it } from "vitest";
import { branchesByFile, judgeCoverage } from "./coverage-floors.mjs";
import { matchedSafetyFiles, SAFETY_FILES, safetyFilesOnDisk } from "./coverage-safety-files.mjs";

const root = path.join(import.meta.dirname, "..");
const FILE = "src/lib/boarding/readiness/calculate.ts";
const at = (line) => ({ start: { line, column: 0 }, end: { line, column: 9 } });
const entry = (branches) => ({
  branchMap: Object.fromEntries(
    branches.map(({ line, sides }, id) => [id, { loc: at(line), locations: sides.map(at) }]),
  ),
  b: Object.fromEntries(branches.map(({ counts }, id) => [id, counts])),
});

describe("a safety file's branches", () => {
  it("reads each side of a branch by repository path, whatever checkout the shard ran in", () => {
    const branches = branchesByFile({
      [`/home/runner/work/diveday/diveday/${FILE}`]: entry([
        { line: 4, sides: [5, 7], counts: [3, 0] },
      ]),
    });
    expect(branches.get(FILE)).toEqual([
      { line: 5, ran: true },
      { line: 7, ran: false },
    ]);
  });

  it("puts an else nobody wrote on the line of its if", () => {
    const report = { [FILE]: entry([{ line: 4, sides: [4, 4], counts: [1, 0] }]) };
    report[FILE].branchMap[0].locations[1] = { start: {}, end: {} };
    expect(branchesByFile(report).get(FILE)[1]).toEqual({ line: 4, ran: false });
  });

  it.each([null, [], "bad"])("refuses a malformed report %j", (report) => {
    expect(() => branchesByFile(report)).toThrow(/must be an object/);
  });

  it.each([
    {},
    { branchMap: {} },
    { branchMap: { 0: { loc: at(1), locations: [at(1)] } }, b: {} },
    { branchMap: { 0: { loc: at(1), locations: [at(1)] } }, b: { 0: [1, 2] } },
    { branchMap: { 0: { loc: at(1), locations: [at(1)] } }, b: { 0: [0.5] } },
    { branchMap: { 0: { loc: at(1), locations: [at(1)] } }, b: { 0: ["1"] } },
    { branchMap: { 0: { locations: [at(1)] } }, b: { 0: [1] } },
  ])("refuses malformed branch data %j", (bad) => {
    expect(() => branchesByFile({ [FILE]: bad })).toThrow(FILE);
  });

  it("reads a missing else counted below zero as untested", () => {
    const entry = {
      branchMap: { 0: { loc: at(4), locations: [at(4), { start: {}, end: {} }] } },
      b: { 0: [10, -4] },
    };
    expect(branchesByFile({ [FILE]: entry }).get(FILE)).toEqual([
      { line: 4, ran: true },
      { line: 4, ran: false },
    ]);
  });

  it("refuses one untested branch among many, on every line it finds one", () => {
    const branches = [
      { line: 4, sides: [4, 5, 6, 7], counts: [1, 1, 1, 0] },
      { line: 9, sides: [9, 9], counts: [0, 0] },
    ];
    const problems = judgeCoverage({ report: { [FILE]: entry(branches) }, files: [FILE] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${FILE}: no test takes the branch at line 7, 9.`);
  });

  it("passes a file whose every branch a test takes", () => {
    const branches = [{ line: 4, sides: [4, 5], counts: [1, 3] }];
    expect(judgeCoverage({ report: { [FILE]: entry(branches) }, files: [FILE] })).toEqual([]);
  });

  it("passes a file with no branches and refuses one with no coverage", () => {
    expect(judgeCoverage({ report: { [FILE]: entry([]) }, files: [FILE] })).toEqual([]);
    expect(judgeCoverage({ report: {}, files: [FILE] })[0]).toContain("no coverage recorded");
  });
});

describe("which files are safety files", () => {
  it("measures every non-test substrate and feature file the safety reviewer patterns match", () => {
    const fixture = [
      "src/db/boarding/readiness.ts",
      "src/db/boarding/readiness.test.ts",
      "src/features/bookings/seat-diver.ts",
      "src/db/seed/nitrox.ts",
      "src/db/seed/medical-alert.ts",
      "src/features/waivers/waiver-guardian-copy.ts",
      "src/test/substrate-fixtures/db/erasure-processor-columns.test-support.ts",
      "src/features/records/guardian-erasure.ts",
      "src/db/schema/erasure.ts",
      "src/features/records/anonymization.ts",
      "src/lib/money/payments/erasure-failure.ts",
      "src/lib/waiver-copy.ts",
      "src/lib/format-date.ts",
      "src/db/shop-setup/shops.ts",
      "src/app/shop/manifests/page.tsx",
      "src/i18n/locales/en-US/diver.json",
      "scripts/manifest-thing.mjs",
    ];
    expect(matchedSafetyFiles(fixture)).toEqual([
      "src/db/boarding/readiness.ts",
      "src/db/schema/erasure.ts",
      "src/features/bookings/seat-diver.ts",
      "src/features/records/anonymization.ts",
      "src/features/records/guardian-erasure.ts",
      "src/features/waivers/waiver-guardian-copy.ts",
      "src/lib/money/payments/erasure-failure.ts",
    ]);
  });

  it("is every file on disk the patterns match", () => {
    expect(SAFETY_FILES).toEqual(safetyFilesOnDisk(root));
    for (const file of [
      "src/db/boarding/readiness/load.ts",
      "src/db/boarding/manifests/build.ts",
      "src/db/gear/nitrox.ts",
    ])
      expect(SAFETY_FILES).toContain(file);
  });
});

describe("feature safety ownership", () => {
  it("keeps moved and future feature logic measured", () => {
    expect(
      matchedSafetyFiles([
        "src/features/boarding/check-in/store.ts",
        "src/features/certifications/card-restore.ts",
        "src/features/safety/future-medical/store.ts",
        "src/features/safety/future-medical/store.test.ts",
      ]),
    ).toEqual([
      "src/features/boarding/check-in/store.ts",
      "src/features/certifications/card-restore.ts",
      "src/features/safety/future-medical/store.ts",
    ]);
  });
});

describe("branchless public contracts", () => {
  it("excludes only source-proven re-exports, retaining executable indexes", async () => {
    const { isReexportOnlyContract } = await import("./coverage-safety-files.mjs");
    expect(
      isReexportOnlyContract(
        '/** contract */\nexport { recordThing, type Thing } from "./store";\nexport type { Kind } from "./rules";',
      ),
    ).toBe(true);
    for (const source of [
      'export function readThing(input) { return input ? "yes" : "no"; }',
      "export const cap = process.env.CAP ? 1 : 2;",
      'import "./side-effects"; export { recordThing } from "./store";',
    ])
      expect(isReexportOnlyContract(source)).toBe(false);
  });
});
