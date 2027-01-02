import { describe, expect, it } from "vitest";
import { holdsSettings, judgeSettings, settingsExceptions } from "./settings-excuses.mjs";

const json = (value) => JSON.stringify(value);
const nothingAllowed = () => false;

function judge(file, before, after, { added = false, allowed = nothingAllowed } = {}) {
  return judgeSettings(
    [
      {
        file,
        before: settingsExceptions(before, file),
        after: settingsExceptions(after, file),
        added,
      },
    ],
    allowed,
  );
}

const biome = (includes, more = []) =>
  json({ overrides: [{ includes: ["src/**", ...includes], plugins: ["clock.grit"] }, ...more] });

describe("biome.json", () => {
  it("refuses a file taken out of a rule that exists", () => {
    const [problem] = judge("biome.json", biome([]), biome(["!src/late.ts"]));
    expect(problem).toMatch(
      /files outside clock\.grit: 1 more than before \(!src\/late\.ts\).*ask Aaron/,
    );
  });

  it("lets a new rule say where it applies, and a renamed file keep its place", () => {
    const rule = { includes: ["src/**", "!src/door.ts"], plugins: ["new.grit"] };
    expect(judge("biome.json", biome([]), biome([], [rule]))).toEqual([]);
    expect(judge("biome.json", biome(["!src/a.ts"]), biome(["!src/b.ts"]))).toEqual([]);
  });

  it("refuses a rule switched off, at the top or for some files", () => {
    const off = { rules: { style: { noShadow: { level: "off" } } } };
    expect(judge("biome.json", json({}), json({ linter: off }))[0]).toMatch(/switched off.*noSh/);
    const override = { includes: ["src/**"], linter: off };
    expect(judge("biome.json", json({}), json({ overrides: [override] }))[0]).toMatch(/noShadow/);
  });

  it("refuses a path no rule reads", () => {
    const files = (includes) => json({ files: { includes } });
    expect(judge("biome.json", files(["**"]), files(["**", "!src/old"]))).toHaveLength(1);
  });

  it("lets through the entry a decision names", () => {
    const allowed = (file, entry) => file === "biome.json" && entry === "!src/late.ts";
    expect(judge("biome.json", biome([]), biome(["!src/late.ts"]), { allowed })).toEqual([]);
  });
});

describe("the other settings files", () => {
  it("refuses a path the types stop reading, under a comment or not", () => {
    const before = '{\n  // why\n  "exclude": ["node_modules"]\n}';
    expect(judge("tsconfig.json", before, json({ exclude: ["node_modules", "src/x"] }))[0]).toMatch(
      /files the types skip: 1 more.*src\/x/,
    );
  });

  it("refuses an Oxlint rule switched off or a path it skips", () => {
    const file = ".oxlintrc.json";
    const before = json({ ignorePatterns: [], rules: { a: "error" } });
    expect(judge(file, before, json({ rules: { a: "off" } }))).toHaveLength(1);
    expect(judge(file, before, json({ overrides: [{ rules: { a: ["off"] } }] }))).toHaveLength(1);
    expect(judge(file, before, json({ ignorePatterns: ["src/x"] }))).toHaveLength(1);
    expect(judge(file, before, json({ overrides: [{ excludeFiles: ["src/x"] }] }))).toHaveLength(1);
  });

  it("refuses a workflow step newly allowed to fail", () => {
    const file = ".github/workflows/ci.yml";
    const step = "      - run: a\n        continue-on-error: ";
    expect(judge(file, "jobs:\n", `jobs:\n${step}true\n`)).toHaveLength(1);
    expect(judge(file, "jobs:\n", `jobs:\n${step}false\n`)).toEqual([]);
  });
});

describe("a check's own list", () => {
  const file = "scripts/check-a.mjs";

  it("refuses one more entry, in an array, a set, a map or an object", () => {
    const lists = [
      ["const ALLOWED = [];", 'const ALLOWED = ["a"];'],
      ["const EXEMPT = new Set([]);", 'const EXEMPT = new Set(["a"]);'],
      ["export const EXEMPT = new Map([]);", 'export const EXEMPT = new Map([["a", "why"]]);'],
      ["export const SKELETON_EXEMPT = {};", 'export const SKELETON_EXEMPT = { a: "why" };'],
    ];
    for (const [before, after] of lists) expect(judge(file, before, after)).toHaveLength(1);
  });

  it("refuses a new list in a check that exists, and lets a new check open with one", () => {
    expect(judge(file, "const a = 1;", 'const ALLOWED = ["a"];')).toHaveLength(1);
    expect(judge(file, "", 'const ALLOWED = ["a"];', { added: true })).toEqual([]);
  });

  it("leaves a shorter list, another list and a limit alone", () => {
    expect(judge(file, 'const ALLOWED = ["a", "b"];', 'const ALLOWED = ["a"];')).toEqual([]);
    expect(judge(file, "const ROOTS = [];", 'const ROOTS = ["src"];')).toEqual([]);
    expect(judge(file, "const MAX_ALLOWED = 1;", "const MAX_ALLOWED = 2;")).toEqual([]);
  });
});

it("holds the settings and the scripts, not tests or the skills' own settings", () => {
  for (const file of [
    "biome.json",
    ".oxlintrc.json",
    "src/worker/tsconfig.json",
    "scripts/voice/shapes.mjs",
  ])
    expect(holdsSettings(file)).toBe(true);
  for (const file of [
    "scripts/check-a.test.mjs",
    ".agents/skills/statechart/scripts/tsconfig.json",
    "package.json",
  ])
    expect(holdsSettings(file)).toBe(false);
});
