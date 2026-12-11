import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const lint = (file, body) => refusals({ [file]: `${body}\n` }, "noRestrictedImports");
const SPAWN =
  'import { spawn } from "node:child_process";\nexport const go = () => spawn("git", ["status"]);';

describe("subprocess imports in scripts", () => {
  it.each([
    "scripts/new-guard.mjs",
    "scripts/check-repo.mjs",
    "scripts/simulate-day/drive.mjs",
    "scripts/lint-rules/helper.mjs",
    "scripts/tool.ts",
  ])("refuses node:child_process in %s", (file) => {
    expect(lint(file, SPAWN)).toEqual([`${file}:1`]);
  });

  it("refuses the bare module name too", () => {
    expect(lint("scripts/new-guard.mjs", 'import { execSync } from "child_process";')).toEqual([
      "scripts/new-guard.mjs:1",
    ]);
  });

  it("names the wrappers in its message", () => {
    const { diagnostics } = lintFixtures({ "scripts/new-guard.mjs": `${SPAWN}\n` });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "noRestrictedImports");
    expect(refusal?.message).toMatch(/scripts\/subprocess\.mjs/);
  });

  it.each([
    "scripts/subprocess.mjs",
    "scripts/e2e-server.mjs",
    "scripts/dev-server.mjs",
    "scripts/new-guard.test.mjs",
  ])("leaves %s alone", (file) => {
    expect(lint(file, SPAWN)).toEqual([]);
  });

  it("leaves the wrappers' own import alone", () => {
    expect(
      lint(
        "scripts/new-guard.mjs",
        'import { runBounded } from "./subprocess.mjs";\nexport const r = runBounded;',
      ),
    ).toEqual([]);
  });
});
