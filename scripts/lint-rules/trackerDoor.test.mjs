import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "scripts/file-something.mjs";
const IMPORT = 'import { readBounded, runBounded } from "./subprocess.mjs";\n';
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORT}${body}\n` }, "trackerDoor");

describe("trackerDoor", () => {
  it.each([
    ['runBounded("gh", ["issue", "create", "--title", title], { timeoutMs: 1 });'],
    ["readBounded('gh', ['pr', 'view', String(n)], { timeoutMs: 1 });"],
  ])("refuses a spawned gh issue or gh pr: %s", (body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it("leaves gh api, other commands and the tracker itself alone", () => {
    expect(lint('runBounded("gh", ["api", "repos/o/r/issues"], { timeoutMs: 1 });')).toEqual([]);
    expect(lint('runBounded("git", ["issue"], { timeoutMs: 1 });')).toEqual([]);
    expect(
      lint('runBounded("gh", ["issue", "list"], { timeoutMs: 1 });', "scripts/tracker.mjs"),
    ).toEqual([]);
  });
});
