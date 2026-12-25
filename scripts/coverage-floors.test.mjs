import path from "node:path";
import { describe, expect, it } from "vitest";
import { BRANCH_FLOOR, branchesByFile, judgeCoverage, judgeFile } from "./coverage-floors.mjs";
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
const ran = (line) => ({ opens: line, line, ran: true });
const missed = (line, opens = line) => ({ opens, line, ran: false });
const tenRan = Array.from({ length: 10 }, (_, i) => ran(i + 1));

describe("a safety file's branches", () => {
  it("reads each side of a branch by repository path, whatever checkout the shard ran in", () => {
    const branches = branchesByFile({
      [`/home/runner/work/diveday/diveday/${FILE}`]: entry([
        { line: 4, sides: [5, 7], counts: [3, 0] },
      ]),
    });
    expect(branches.get(FILE)).toEqual([
      { opens: 4, line: 5, ran: true },
      { opens: 4, line: 7, ran: false },
    ]);
  });

  it("puts an else nobody wrote on the line of its if", () => {
    const report = { [FILE]: entry([{ line: 4, sides: [4, 4], counts: [1, 0] }]) };
    report[FILE].branchMap[0].locations[1] = { start: {}, end: {} };
    expect(branchesByFile(report).get(FILE)[1]).toEqual({ opens: 4, line: 4, ran: false });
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
      { opens: 4, line: 4, ran: true },
      { opens: 4, line: 4, ran: false },
    ]);
  });

  it("refuses an untested branch on a line the change touched", () => {
    const branches = [...tenRan, missed(20)];
    const problems = judgeFile({ file: FILE, branches, changed: new Set([20]) });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("no test takes at line 20");
  });

  it("refuses a side that opens on a changed line and lands below it", () => {
    const branches = [...tenRan, missed(24, 20)];
    expect(judgeFile({ file: FILE, branches, changed: new Set([20]) })).toHaveLength(1);
  });

  it("leaves alone an untested branch the change did not touch", () => {
    const branches = [...tenRan, missed(20)];
    expect(judgeFile({ file: FILE, branches, changed: new Set([3, 21]) })).toEqual([]);
    expect(judgeFile({ file: FILE, branches })).toEqual([]);
  });

  it(`holds every file to ${BRANCH_FLOOR}%, changed or not`, () => {
    const eight = tenRan.slice(0, 8);
    expect(judgeFile({ file: FILE, branches: [...eight, missed(9), missed(10)] })).toEqual([]);
    const [problem] = judgeFile({
      file: FILE,
      branches: [...eight, missed(9), missed(10), missed(11)],
    });
    expect(problem).toContain("8 of its 11 branches (72.7%)");
    expect(problem).toContain("line 9, 10, 11");
  });

  it("refuses a file nobody edited once a test stops taking a branch main's tests took", () => {
    const now = [...tenRan, missed(20), missed(30)];
    const [problem] = judgeFile({
      file: FILE,
      branches: now,
      was: [...tenRan, missed(20), ran(30)],
    });
    expect(problem).toContain("2 branches no test takes, 1 more than on main");
    expect(judgeFile({ file: FILE, branches: now, was: now })).toEqual([]);
    expect(judgeFile({ file: FILE, branches: now, was: [...now, missed(40)] })).toEqual([]);
  });

  it("compares each file with its own branches on main, and a file new to main with none", () => {
    const report = {
      [FILE]: entry([{ line: 4, sides: [4, 5, 6, 7, 8], counts: [1, 1, 1, 1, 0] }]),
    };
    const main = { [FILE]: entry([{ line: 4, sides: [4, 5, 6, 7, 8], counts: [1, 1, 1, 1, 1] }]) };
    expect(judgeCoverage({ report, files: [FILE], mainReport: main })).toHaveLength(1);
    expect(judgeCoverage({ report, files: [FILE], mainReport: {} })).toEqual([]);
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
