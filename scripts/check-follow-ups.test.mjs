import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  closedLabelSweep,
  findIssueProblems,
  INBOX_CEILING,
  inboxProblem,
  missingTouchedProblem,
  nearDuplicate,
  questionRoutingMoves,
  readyIssueProblems,
  SKIPPED_EXIT,
  TOUCHED_TIMEOUT,
  titleWords,
  touchedPathAccepted,
  touchedPathExists,
  unverifiedTouchedProblem,
} from "./check-follow-ups.mjs";

const valid = {
  number: 123,
  title: "Enforce the deposit window on the booking form",
  body: `**Kind:** improvement
**Effort:** M
**Touches:** \`src/lib\`, \`docs/agents/issue-tracker.md\`

## What I noticed

The booking form accepts a deposit smaller than the cancellation window implies, so a diver can
hold a seat for less than the shop can recover if they cancel late.

## Why it isn't already done

Outside the scope I was given, and the floor is a pricing policy call rather than an engineering
one — a shop may want to accept the exposure to fill a boat.

## Proposed change

Validate the deposit against the cancellation window where the form is submitted, and surface the
refusal on the field rather than in a page banner.

## Prompt

\`\`\`text
In the diveday repo, make the booking form refuse a deposit that is smaller than the cancellation
window can recover. Read src/lib and the surrounding tests first, put the rule in the domain layer
rather than the route, and surface the refusal on the field with the Field error prop rather than a
page banner. Done when a failing regression test passes and pnpm check is green. Close this issue
when the work lands.
\`\`\`
`,
};

const problemsFor = (body, overrides = {}) =>
  findIssueProblems({ ...valid, body, ...overrides }).problems;

describe("a well-formed issue", () => {
  it("passes", () => {
    expect(problemsFor(valid.body)).toEqual([]);
  });

  /**
   * The bug this pins cost two round trips of CI on 2026-09-04. `section()`
   * found a heading with a bare `indexOf("## " + heading)`, which matches the
   * *prose* of an issue that quotes a required heading name — so it read the
   * rest of that sentence as the section body and reported the real section
   * missing. Issue #1356 was about this very format and could not describe it;
   * its first attempted fix tripped the same bug again by containing the
   * string in a fenced code sample.
   */
  it("is not fooled by a required heading name quoted in the prose", () => {
    const quoting = valid.body.replace(
      "The booking form accepts",
      'The four sections a follow-up needs are "## What I noticed", "## Why it isn\'t already done",\n' +
        '"## Proposed change" and "## Prompt", and none of them may be empty. The booking form accepts',
    );
    expect(problemsFor(quoting)).toEqual([]);
  });

  it("reports the paths the caller checks against disk", () => {
    expect(findIssueProblems(valid).touched).toEqual(["src/lib", "docs/agents/issue-tracker.md"]);
  });

  it("accepts curly apostrophes in the section headings", () => {
    const curly = valid.body.replace("Why it isn't", "Why it isn’t");
    expect(problemsFor(curly)).toEqual([]);
  });

  it("refuses a title that only names an area", () => {
    expect(problemsFor(valid.body, { title: "Deposits" }).join()).toMatch(
      /should say what should happen/,
    );
  });
});

describe("metadata", () => {
  it("refuses an unknown kind or effort", () => {
    expect(
      problemsFor(valid.body.replace("**Kind:** improvement", "**Kind:** thought")).join(),
    ).toMatch(/Kind/);
    expect(problemsFor(valid.body.replace("**Effort:** M", "**Effort:** XL")).join()).toMatch(
      /Effort/,
    );
  });

  it("requires at least one touched path", () => {
    const untouched = valid.body.replace(/\*\*Touches:\*\*.*\n/, "**Touches:** the booking form\n");
    expect(problemsFor(untouched).join()).toMatch(/Touches/);
  });

  it("reads the paths on a Touches line's wrapped continuation lines", () => {
    // Authors wrap these lines the way the old file-based entries did, so real
    // paths can land on line two and beyond.
    const wrapped = valid.body.replace(
      "**Touches:** `src/lib`, `docs/agents/issue-tracker.md`",
      "**Touches:** `src/lib`,\n  `docs/agents/issue-tracker.md`,\n  `scripts/check-follow-ups.mjs`",
    );
    expect(findIssueProblems({ ...valid, body: wrapped }).touched).toEqual([
      "src/lib",
      "docs/agents/issue-tracker.md",
      "scripts/check-follow-ups.mjs",
    ]);
    expect(problemsFor(wrapped)).toEqual([]);
  });

  it("stops a wrapped field at the next bullet", () => {
    const wrapped = valid.body.replace(
      "**Kind:** improvement",
      "**Kind:** improvement\n  and a wrapped note about why",
    );
    expect(problemsFor(wrapped).join()).toMatch(/Kind/);
    expect(findIssueProblems({ ...valid, body: wrapped }).touched).toEqual([
      "src/lib",
      "docs/agents/issue-tracker.md",
    ]);
  });
});

describe("substance", () => {
  it("catches a missing section", () => {
    const truncated = valid.body.replace("## Proposed change", "## Something else");
    expect(problemsFor(truncated).join()).toMatch(/Proposed change/);
  });

  it("catches a section stubbed with a shrug", () => {
    const stubbed = valid.body.replace(
      /## Why it isn't already done\n[\s\S]*?\n## Proposed change/,
      "## Why it isn't already done\n\nOut of scope.\n\n## Proposed change",
    );
    expect(problemsFor(stubbed).join()).toMatch(/placeholder/);
  });

  it("catches unfilled template scaffolding", () => {
    const copied = valid.body.replace("a pricing policy call", "TBD");
    expect(problemsFor(copied).join()).toMatch(/unfilled template text/);
  });
});

describe("the prompt", () => {
  it("requires a fenced block", () => {
    const unfenced = valid.body.replace(/```text\n[\s\S]*?```/, "Fix the deposit window.");
    expect(problemsFor(unfenced).join()).toMatch(/fenced code block/);
  });

  it("refuses a prompt too short to brief a session with no context", () => {
    const terse = valid.body.replace(
      /```text\n[\s\S]*?```/,
      "```text\nFix the deposit window in src/lib. Close this issue.\n```",
    );
    expect(problemsFor(terse).join()).toMatch(/too short/);
  });

  it("refuses a prompt that names no files", () => {
    const vague = valid.body.replace(/src\/lib and the surrounding tests/, "the booking code");
    expect(problemsFor(vague).join()).toMatch(/names no repo path/);
  });

  /**
   * The allowlist was `src|scripts|docs|e2e|infra|drizzle`, so a follow-up about
   * CI — whose only honest path is under `.github/` — was told it "names no repo
   * path" and failed the whole repository's `check:repo`. Issue #1295 is exactly
   * that ticket, and it was written correctly.
   */
  it("accepts the two directories a CI or asset follow-up has to name", () => {
    for (const path of [".github/workflows/ci.yml", "public/embed.js"]) {
      const rewritten = valid.body.replace(/src\/lib and the surrounding tests/, path);
      expect(problemsFor(rewritten).join(), path).not.toMatch(/names no repo path/);
    }
  });

  it("requires the prompt to say it closes the issue", () => {
    const orphan = valid.body.replace(/\s*Close this issue\s*when the work lands\./, "");
    expect(problemsFor(orphan).join()).toMatch(/must tell the session to close this issue/);
  });

  // Issue #632 was written correctly and failed anyway: its closing sentence wrapped between
  // "close" and "this issue", and the gap in the pattern refuses a newline. The check now tests
  // the prompt with its whitespace collapsed, so where a sentence happens to wrap is irrelevant.
  it("accepts a close instruction split across a line wrap", () => {
    const wrapped = valid.body.replace(
      /\s*Close this issue\s*when the work lands\./,
      "\nLanding them as three PRs is fine; close\nthis issue when the last one lands.",
    );
    expect(problemsFor(wrapped).join()).not.toMatch(/must tell the session to close this issue/);
  });

  it("accepts a past-tense close instruction too", () => {
    const past = valid.body.replace("Close this issue\nwhen the work lands.", "Closed this issue.");
    expect(problemsFor(past)).toEqual([]);
  });
});

describe("waiting-on-external", () => {
  const waitingOn =
    "**Waiting on:** an upstream release that fixes the merge order; check that package's" +
    ' CHANGELOG for "endpoint" whenever it is bumped\n';
  const withWaitingOn = (body) => body.replace("**Kind:**", `${waitingOn}**Kind:**`);
  const waitingProblems = (body) =>
    findIssueProblems({ ...valid, body }, { waiting: true }).problems;

  it("passes when it names the event and how to check it", () => {
    expect(waitingProblems(withWaitingOn(valid.body))).toEqual([]);
  });

  it("requires a Waiting on line", () => {
    expect(waitingProblems(valid.body).join()).toMatch(/needs a \*\*Waiting on:\*\* line/);
  });

  it("refuses a Waiting on line too short to check cold", () => {
    const vague = valid.body.replace("**Kind:**", "**Waiting on:** upstream\n**Kind:**");
    expect(waitingProblems(vague).join()).toMatch(/too short to check cold/);
  });

  it("does not demand Waiting on when the label is absent", () => {
    expect(problemsFor(valid.body)).toEqual([]);
  });
});

describe("parked", () => {
  const parkedProblems = (body) => findIssueProblems({ ...valid, body }, { parked: true }).problems;

  it("requires a Parked line", () => {
    expect(parkedProblems(valid.body).join()).toMatch(/needs a \*\*Parked:\*\* line/);
  });

  it("passes once it says what would un-park it", () => {
    const explained = valid.body.replace(
      "**Kind:**",
      "**Parked:** until the pricing model settles\n**Kind:**",
    );
    expect(parkedProblems(explained)).toEqual([]);
  });
});

describe("what counts as a touched path", () => {
  const touches = (line) =>
    valid.body.replace("**Touches:** `src/lib`, `docs/agents/issue-tracker.md`", line);

  it("accepts a path that names a line, and checks the file", () => {
    const entry = touches("**Touches:** `src/lib/time/clock.ts:42`, `src/db:10:3`");
    expect(findIssueProblems({ ...valid, body: entry }).touched).toEqual([
      "src/lib/time/clock.ts",
      "src/db",
    ]);
    expect(problemsFor(entry)).toEqual([]);
  });

  it("ignores a backticked token that is not a path", () => {
    const entry = touches(
      "**Touches:** `src/i18n/locales/en-US/diver.json` (`marketing.product.notCovered.gearSerials`)",
    );
    expect(findIssueProblems({ ...valid, body: entry }).touched).toEqual([
      "src/i18n/locales/en-US/diver.json",
    ]);
    expect(problemsFor(entry)).toEqual([]);
  });

  it("still demands at least one real path", () => {
    const entry = touches("**Touches:** `importer.honesty.receiptsService`, `someOtherKey`");
    expect(problemsFor(entry).join()).toMatch(/Touches/);
  });
});

/**
 * Issue #1339 named `src/i18n/locales/<locale>/staff/trips.json` with a star for
 * the locale — the honest answer for a change that edits the same namespace in
 * every locale — and the literal `access()` failed it, reddening PR #1335, a
 * branch with nothing to do with it. One match is enough; nothing matching is
 * still a failure, and it has to say which kind of nothing it found.
 */
describe("a glob in Touches", () => {
  const root = path.join(import.meta.dirname, "..");

  it("accepts a pattern that expands to at least one file", async () => {
    expect(await touchedPathExists(root, "src/i18n/locales/*/staff/trips.json")).toBe(true);
  });

  it("says timeout rather than yes when the walk runs out of budget", async () => {
    // The first version answered `true` here, and both callers read `true` as
    // "the path exists" — so a glob expensive enough to blow the budget was
    // accepted, and the filing door would have published it (`sourcery-ai` on
    // PR 1743). The two callers want opposite answers, so the outcome has to
    // be distinguishable from both `true` and `false`.
    expect(TOUCHED_TIMEOUT).not.toBe(true);
    expect(TOUCHED_TIMEOUT).not.toBe(false);
    expect(touchedPathAccepted(TOUCHED_TIMEOUT)).toBe(true);
    expect(touchedPathAccepted(true)).toBe(true);
    expect(touchedPathAccepted(false)).toBe(false);
  });

  it("names the budget in the sentence the filing door refuses with", async () => {
    // The guard that reads an already-filed issue accepts a timeout; the door
    // about to make one public refuses it, and has to say why in terms a filer
    // can act on.
    const problem = unverifiedTouchedProblem("src/**/*.ts");
    expect(problem).toMatch(/could not be checked/);
    expect(problem).toMatch(/budget/);
    expect(problem).not.toMatch(/does not exist/);
  });

  it("refuses a pattern that climbs out of the checkout, rather than walking it", async () => {
    // Without this, an issue body is a file-existence oracle for whatever runs
    // `check:repo`: the pass or fail is one readable bit per pattern, in a CI
    // log (`security-reviewer`, issue 1356).
    expect(await touchedPathExists(root, "../../../etc/ssh/*")).toBe(false);
    expect(await touchedPathExists(root, "/etc/*")).toBe(false);
  });

  it("says the pattern points outside rather than that it matched no files", async () => {
    // The two are different mistakes and a filer fixes them differently.
    expect(missingTouchedProblem("../../*.ts")).toMatch(/points outside the checkout/);
    expect(missingTouchedProblem("src/does-not-exist/*.ts")).toMatch(/matched no files/);
  });

  it("refuses a pattern that expands to nothing", async () => {
    expect(await touchedPathExists(root, "src/i18n/locales/*/staff/no-such-namespace.json")).toBe(
      false,
    );
  });

  it("checks a plain path exactly as it always did", async () => {
    expect(await touchedPathExists(root, "scripts/check-follow-ups.mjs")).toBe(true);
    expect(await touchedPathExists(root, "scripts/not-a-real-guard.mjs")).toBe(false);
  });

  /**
   * The regression this expansion caused, and the reason the literal lookup now
   * runs first for every token. Next's dynamic segments are square brackets, so
   * to a glob `[shopSlug]` is a character class matching one of `s h o p S l u
   * g` — never a directory of that name. Most of this repository's route tree
   * is such a path, and on 2026-09-12 issues #1803 and #1804 named four that
   * all exist, which reddened `Repository safeguards` on every open pull
   * request at once: the exact outage #1339's expansion was added to stop.
   */
  it("resolves a Next dynamic-route path, whose brackets are not a character class", async () => {
    expect(
      await touchedPathExists(root, "src/app/shop/[shopSlug]/trips/[id]/_arrivals/actions.ts"),
    ).toBe(true);
    expect(
      await touchedPathExists(
        root,
        "src/app/shop/[shopSlug]/trips/[id]/_components/AddDiverSection.tsx",
      ),
    ).toBe(true);
  });

  it("still refuses a dynamic-route path that names nothing", async () => {
    expect(await touchedPathExists(root, "src/app/shop/[shopSlug]/no-such-file.ts")).toBe(false);
  });

  /**
   * Containment used to guard only the glob branch, so a literal token with no
   * glob character in it was joined onto the root and answered from wherever it
   * landed — the same file-existence oracle, reachable by writing the path out
   * in full (`security-reviewer`, issue 1356).
   */
  it("refuses a literal path that climbs out of the checkout, not only a pattern", async () => {
    expect(await touchedPathExists(root, "../../../etc/passwd")).toBe(false);
    expect(await touchedPathExists(root, "/etc/passwd")).toBe(false);
  });

  it("says a pattern matched nothing, rather than reading as a typo", () => {
    expect(missingTouchedProblem("src/i18n/locales/*/staff/nope.json")).toMatch(/matched no files/);
    expect(missingTouchedProblem("src/lib/nope.ts")).not.toMatch(/matched no files/);
  });

  /**
   * **A Next.js dynamic segment is a real path and a character class at once.**
   * `src/app/ready/[token]/page.tsx` is spelled exactly right on disk and
   * expands to `src/app/ready/t/page.tsx` and friends, none of which exist —
   * so reading it only as a pattern refused a path anybody could `cat`, and
   * the sentence said "does not exist" about a file that does. Three rounds of
   * red `Repository safeguards` on PR #1746 (issue #1761).
   */
  it("resolves a bracketed route path that is on disk, before expanding it", async () => {
    expect(await touchedPathExists(root, "src/app/(token)/ready/[token]/page.tsx")).toBe(true);
  });

  it("still refuses a bracketed path that is not on disk under that spelling", async () => {
    expect(await touchedPathExists(root, "src/app/ready/[token]/not-a-real-action.ts")).toBe(false);
  });

  it("names the character that made a token a pattern", () => {
    // "matched no files" alone reads as "your path is wrong" when the truth is
    // often "your path is a glob", and a filer cannot act on the difference
    // without being told which character did it.
    const problem = missingTouchedProblem("src/app/ready/[token]/nope.ts");
    expect(problem).toMatch(/“\[”/);
    expect(problem).toMatch(/glob character/);
    expect(missingTouchedProblem("src/lib/nope.ts")).not.toMatch(/glob character/);
  });
});

describe("readyIssueProblems, the Touches check after triage", () => {
  const root = path.join(import.meta.dirname, "..");

  it("names a path a ready-for-agent issue points at that is not in the tree", async () => {
    const issue = {
      number: 2356,
      title: "Split the waivers index",
      body: "**Touches:** `src/db/waivers-index.ts`, `scripts/claims.mjs`\n\nAn agent brief.",
    };
    const problems = await readyIssueProblems(root, issue);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/#2356 .*src\/db\/waivers-index\.ts/);
  });

  it("leaves alone a triaged body with no Touches line or with every path present", async () => {
    expect(await readyIssueProblems(root, { number: 1, title: "t", body: "## Brief" })).toEqual([]);
    const present = { number: 2, title: "t", body: "**Touches:** `scripts/claims.mjs:60`" };
    expect(await readyIssueProblems(root, present)).toEqual([]);
  });
});

/**
 * The three outcomes, at the process boundary rather than through
 * `findIssueProblems` — because the thing under test *is* the exit code, and the
 * bug this covers (issue #1097) was that a skipped guard and a passing one were
 * indistinguishable to `check-repo.mjs`, which reads nothing else.
 *
 * Each case supplies its own `gh` on a private PATH: absent, malformed, or
 * answering with a real issue. The stub answers every `gh api` call (the
 * `needs-triage` list and the `ready-for-agent` list) with the same document. `PATH=/usr/bin:/bin` is not enough on its own —
 * a machine that happens to have `gh` in `/usr/bin` would silently run the
 * network case and hang.
 */
describe("exit codes", () => {
  const stubDir = mkdtempSync(path.join(tmpdir(), "follow-ups-gh-"));

  const runWithGh = (script) => {
    if (script === null) {
      rmSync(path.join(stubDir, "gh"), { force: true });
    } else {
      writeFileSync(path.join(stubDir, "gh"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    }
    return spawnSync(process.execPath, [path.join(import.meta.dirname, "check-follow-ups.mjs")], {
      // Only the stub dir: an inherited PATH would let a real `gh` answer.
      env: { ...process.env, PATH: stubDir },
      encoding: "utf8",
    });
  };

  afterAll(() => rmSync(stubDir, { recursive: true, force: true }));

  it("exits SKIPPED_EXIT, not 0, when gh cannot answer", () => {
    const result = runWithGh(null);
    expect(result.status).toBe(SKIPPED_EXIT);
    // The reason travels with the code — a bare exit 2 would be its own puzzle.
    expect(`${result.stdout}${result.stderr}`).toMatch(/skipping/i);
  });

  it("exits SKIPPED_EXIT when gh answers with something unparseable", () => {
    const result = runWithGh("echo 'not json'");
    expect(result.status).toBe(SKIPPED_EXIT);
  });

  it("still fails with 1 when gh answers and the inbox is malformed", () => {
    // A `needs-triage` issue missing every required section — the exact shape
    // that was reddening CI while local runs read green.
    const malformed = JSON.stringify([
      { number: 9001, title: "Something I noticed", body: "no header, no sections", labels: [] },
    ]);
    // `echo`, never `cat`: PATH holds only the stub dir, so the stub can call
    // shell builtins and nothing else. A `cat` heredoc here exited non-zero and
    // read as an unreachable `gh`, which is the very outcome under test.
    const result = runWithGh(`echo '${malformed}'`);
    expect(result.status).toBe(1);
    expect(result.status).not.toBe(SKIPPED_EXIT);
  });

  it("exits 0 when gh answers and the inbox is clean", () => {
    const result = runWithGh(`echo '${JSON.stringify([])}'`);
    expect(result.status).toBe(0);
  });
});

/**
 * The pre-flight door onto the same rules (issue #1537). Its whole reason to
 * exist is that a malformed issue reddens `Repository safeguards` on **every
 * open pull request**, and the whole-tracker run needs `gh`, which the cloud
 * containers these issues are written in do not have — so before this, an agent
 * could not check its own draft and CI was the first answer. These cases run
 * the script with **no `gh` on PATH at all**, which is the condition that
 * matters: the draft mode must work exactly where the tracker mode cannot.
 */
describe("--body, the pre-flight for one drafted issue", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "follow-ups-draft-"));
  const emptyPath = mkdtempSync(path.join(tmpdir(), "follow-ups-nopath-"));

  const draft = (name, body) => {
    const file = path.join(dir, name);
    writeFileSync(file, body);
    return file;
  };

  const run = (...args) =>
    spawnSync(process.execPath, [path.join(import.meta.dirname, "check-follow-ups.mjs"), ...args], {
      // No `gh` anywhere: the point of this mode is working without one.
      env: { ...process.env, PATH: emptyPath },
      cwd: path.join(import.meta.dirname, ".."),
      encoding: "utf8",
    });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(emptyPath, { recursive: true, force: true });
  });

  it("exits 0 on a body that would pass in the tracker", () => {
    const result = run("--body", draft("good.md", valid.body), "--title", valid.title);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/valid follow-up body/);
  });

  it("exits non-zero and names each problem on a body that would not", () => {
    // The exact shape that took out four CI runs on 2026-09-08 (#1526): plain
    // labels instead of bold metadata, a Kind and Effort outside the
    // vocabulary, an unbackticked path, and none of the four sections.
    const result = run(
      "--body",
      draft(
        "bad.md",
        "Kind: docs / correctness-of-comment\nEffort: XS\nTouches: src/db/seed/trip-legs.ts\n\nThe comment disagrees with the code.\n",
      ),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/\*\*Kind:\*\* must be one of/);
    expect(result.stderr).toMatch(/\*\*Effort:\*\* must be one of/);
    expect(result.stderr).toMatch(/missing section “What I noticed”/);
    // And it says *why* this is worth fixing before filing rather than after.
    expect(result.stderr).toMatch(/fails the scheduled `check:follow-ups` run for everyone/);
  });

  it("does not blame the draft for a title the caller has not written yet", () => {
    // A title under three words is its own finding, and a caller checking a
    // body has often not settled one. The placeholder keeps that complaint out
    // of a list about the body.
    const result = run("--body", draft("untitled.md", valid.body));
    expect(result.status).toBe(0);
  });

  /**
   * Strict on purpose. This tool exists to catch a mistake before it costs
   * every open pull request an hour, so an invocation that quietly succeeds
   * while checking something other than what was meant is the one outcome
   * worth engineering against — a silently-ignored typo would defeat the whole
   * point of having it (Sourcery finding on #1559).
   */
  it.each([
    ["a --body with no path", ["--body", "--title", "x"], /needs a path/],
    ["a mistyped flag", ["--body", "good.md", "--boddy", "other.md"], /unrecognised argument/],
    ["a repeated flag", ["--body", "a.md", "--body", "b.md"], /given twice/],
    ["a stray positional", ["good.md"], /unrecognised argument/],
    ["a --title with no body", ["--title", "x"], /only meaningful beside/],
    ["a --title with no value", ["--body", "good.md", "--title"], /--title needs/],
    // A mistyped escape hatch must be refused rather than ignored: silently
    // dropping it turns a deliberate override into a refusal nobody can
    // explain, which is how people stop running the validator at all.
    [
      "a mistyped escape hatch",
      ["--body", "good.md", "--allow-unresolved-touch"],
      /unrecognised argument/,
    ],
    ["the escape hatch with no body", ["--allow-unresolved-touches"], /only meaningful beside/],
  ])("refuses %s", (_name, args, expected) => {
    // `good.md` is real, so a case that fails here failed on the arguments
    // rather than on a missing file.
    draft("good.md", valid.body);
    const result = run(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(expected);
  });

  it("says so when the file is not there", () => {
    const result = run("--body", path.join(dir, "absent.md"));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/could not read/);
  });

  /**
   * **The hole this door had, and the reason an exit code is worth anything.**
   * Until 2026-09-12 an unresolved `Touches:` path printed a warning, then
   * printed "is a valid follow-up body", then exited 0 — while the same body,
   * once filed, failed the tracker scan and reddened `Repository safeguards` in
   * every open pull request at once. The validator said yes to the exact body
   * CI said no to, and a session that trusted the exit code filed it anyway
   * (issue #1761).
   */
  it("refuses a Touches path that is not on disk, the way the tracker scan does", () => {
    const body = valid.body.replace(
      "**Touches:** `src/lib`, `docs/agents/issue-tracker.md`",
      "**Touches:** `src/lib/not-a-real-file-here.ts`",
    );
    const result = run("--body", draft("future.md", body));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/does not exist/);
    // And it names the way out, because a refusal that does not is one people
    // route around.
    expect(result.stderr).toMatch(/--allow-unresolved-touches/);
  });

  it("accepts one with --allow-unresolved-touches, still saying what it costs", () => {
    // The lenient reading is real and stays reachable: a draft written on a
    // branch may legitimately name a path that branch adds. It is a flag rather
    // than the default because the cost lands on every *other* session's check.
    const body = valid.body.replace(
      "**Touches:** `src/lib`, `docs/agents/issue-tracker.md`",
      "**Touches:** `src/lib/not-a-real-file-here.ts`",
    );
    const result = run("--body", draft("future-allowed.md", body), "--allow-unresolved-touches");
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/valid follow-up body/);
    expect(result.stderr).toMatch(/not on disk here/);
  });

  it("still exits 0 on a body whose every path resolves", () => {
    // The case that stops the strictness above from refusing every good draft.
    const body = valid.body.replace(
      "**Touches:** `src/lib`, `docs/agents/issue-tracker.md`",
      "**Touches:** `src/app/(token)/ready/[token]/page.tsx`",
    );
    const result = run("--body", draft("bracketed.md", body));
    expect(result.status).toBe(0);
    expect(result.stderr).not.toMatch(/does not exist/);
  });

  it("says nothing about a Touches glob that matches real files", () => {
    const body = valid.body.replace(
      "**Touches:** `src/lib`, `docs/agents/issue-tracker.md`",
      "**Touches:** `src/i18n/locales/*/staff/trips.json`",
    );
    const result = run("--body", draft("glob-hit.md", body));
    expect(result.status).toBe(0);
    expect(result.stderr).not.toMatch(/not on disk here/);
  });

  it("refuses a Touches glob that matches nothing, and names the metacharacter", () => {
    const body = valid.body.replace(
      "**Touches:** `src/lib`, `docs/agents/issue-tracker.md`",
      "**Touches:** `src/i18n/locales/*/staff/no-such-namespace.json`",
    );
    const result = run("--body", draft("glob-miss.md", body));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/matched no files/);
    expect(result.stderr).toMatch(/“\*”/);
  });
});

describe("the inbox ceiling", () => {
  it("fails the scheduled run only above the ceiling", () => {
    expect(INBOX_CEILING).toBe(40);
    expect(inboxProblem(40)).toBeNull();
    expect(inboxProblem(128)).toMatch(/128 issues are open under label:needs-triage/);
  });
});

describe("near-duplicate titles", () => {
  it("reduces a title to its words, leading verb, stopwords, case and punctuation aside", () => {
    expect([...titleWords("Add a visual capture of the empty Gear page")]).toEqual([
      "visual",
      "capture",
      "empty",
      "gear",
      "page",
    ]);
    expect([...titleWords("Don't: refuse `x`")]).toEqual(["dont", "refuse", "x"]);
  });

  // 2026-10-13: the six-word key matched only #2412, #2418 and #2423, three different capture
  // requests, and missed duplicates with reworded openings.
  it("leaves three different capture requests apart", () => {
    const open = [
      { number: 2412, title: "Add a visual capture of the empty Gear page" },
      { number: 2418, title: "Add a visual capture of the empty packages page" },
    ];
    expect(nearDuplicate("Add a visual capture of the staff 404", open)).toBeNull();
    expect(nearDuplicate("Add a visual capture of the empty Gear page", open)?.number).toBe(2412);
  });

  it("finds a twin whose opening is reworded or whose words are reordered", () => {
    const open = [
      { number: 2461, title: "Subscribe the Stripe Connect webhook to payout.paid" },
      { number: 2470, title: "Refuse a follow-up body the guard would reject sometimes" },
    ];
    expect(
      nearDuplicate("Make the Stripe Connect webhook subscribe to payout.paid", open)?.number,
    ).toBe(2461);
    expect(nearDuplicate("Refuse a follow-up body the guard would reject", open)?.number).toBe(
      2470,
    );
    expect(nearDuplicate("Subscribe the Stripe webhook to refunds", open)).toBeNull();
    expect(nearDuplicate("", open)).toBeNull();
  });
});

describe("routing the questions already in the inbox", () => {
  const issue = (number, kind, labels = ["needs-triage"]) => ({
    number,
    title: `Issue ${number}`,
    body: `**Kind:** ${kind}\n**Effort:** S`,
    labels: labels.map((name) => ({ name })),
  });

  // 2026-10-13: 31 open needs-triage issues were `**Kind:** question`; the routing to
  // ready-for-human applied only to new filings.
  it("moves every open question to ready-for-human, and nothing else", () => {
    const moves = questionRoutingMoves([
      issue(1, "question"),
      issue(2, "cleanup"),
      issue(3, "question", ["needs-triage", "parked"]),
      issue(4, "improvement"),
    ]);
    expect(moves).toEqual([
      { number: 1, add: ["ready-for-human"], remove: ["needs-triage"] },
      { number: 3, add: ["ready-for-human"], remove: ["needs-triage"] },
    ]);
  });

  it("leaves a body that only mentions the word question alone", () => {
    const mention = {
      ...issue(5, "risk"),
      body: "**Kind:** risk\nIs this a question? **Kind:** question in prose",
    };
    expect(questionRoutingMoves([mention])).toEqual([]);
  });
});

describe("sweeping labels off closed issues", () => {
  it("strips in-progress and ready-for-agent, and keeps needs-triage for persona-bots", () => {
    const closed = [
      { number: 7, labels: [{ name: "in-progress" }, { name: "ready-for-agent" }] },
      { number: 8, labels: [{ name: "needs-triage" }, { name: "bug" }] },
      { number: 9, labels: [{ name: "ready-for-agent" }] },
    ];
    expect(closedLabelSweep(closed)).toEqual([
      { number: 7, remove: ["in-progress", "ready-for-agent"] },
      { number: 9, remove: ["ready-for-agent"] },
    ]);
  });
});
