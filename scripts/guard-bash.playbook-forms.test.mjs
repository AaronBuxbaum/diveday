import { describe, expect, it } from "vitest";

import { LONGEST_PLAIN_SLEEP_SECONDS, unboundedWait, violationFor } from "./guard-bash.mjs";

const scripts = new Set(["test", "check", "lint", "db:generate", "gates", "e2e"]);
const reasonFor = (command) =>
  violationFor(command, scripts, { changes: () => [], runOf: () => null });
const refuses = (command) => reasonFor(command) !== null;

describe("watching CI with curl", () => {
  it("refuses curl against api.github.com and names pnpm gates and gh api", () => {
    const reason = reasonFor(
      "curl -s https://api.github.com/repos/o/r/commits/abc/check-runs | jq .",
    );
    expect(reason).toContain("pnpm gates");
    expect(reason).toContain("gh api");
  });

  it("leaves curl against other hosts and gh api alone", () => {
    expect(refuses("curl -s http://localhost:3000/api/health")).toBe(false);
    expect(refuses("gh api repos/o/r/commits/abc/check-runs --jq '.check_runs[]'")).toBe(false);
  });
});

describe("vitest related", () => {
  it("refuses vitest related and pnpm test --related, naming the focused form", () => {
    expect(reasonFor("pnpm exec vitest related src/db/schema/trips.ts")).toContain(
      "pnpm test <file>",
    );
    expect(refuses("pnpm test --related src/db/schema/trips.ts")).toBe(true);
  });

  it("leaves a test run by path and --changed alone", () => {
    expect(refuses("pnpm test src/db/trips/trips.test.ts")).toBe(false);
    expect(refuses("pnpm test --changed origin/main")).toBe(false);
  });
});

describe("a wait whose only exit is its success marker", () => {
  it("refuses an until or while loop polling with sleep and no bound", () => {
    expect(refuses('until grep -q "serving" /tmp/dev.log; do sleep 2; done')).toBe(true);
    expect(refuses("while ! curl -sf localhost:3000; do sleep 5; done")).toBe(true);
    expect(reasonFor("until test -f /tmp/done; do sleep 1; done")).toContain("timeout 300");
  });

  it("leaves a counted loop, a timeout-wrapped loop, a for loop and a quoted mention alone", () => {
    expect(
      refuses("n=0; until grep -q ok /tmp/x.log || [ $n -ge 60 ]; do n=$((n+1)); sleep 2; done"),
    ).toBe(false);
    expect(refuses("timeout 300 sh -c 'until grep -q ok /tmp/x.log; do sleep 2; done'")).toBe(
      false,
    );
    expect(refuses("for i in 1 2 3; do pnpm lint; sleep 1; done")).toBe(false);
    expect(refuses('git commit -m "until it works; do sleep 5; done"')).toBe(false);
  });

  it("judges the text the shell runs, not a heredoc body", () => {
    expect(unboundedWait("cat <<'EOF'\n          \nEOF")).toBe(false);
  });
});

describe("a long plain sleep", () => {
  it(`refuses sleep over ${LONGEST_PLAIN_SLEEP_SECONDS} seconds, in any unit`, () => {
    expect(refuses("sleep 60")).toBe(true);
    expect(refuses("sleep 2m")).toBe(true);
    expect(refuses("pnpm lint && sleep 120")).toBe(true);
  });

  it("leaves a short sleep and one at the limit alone", () => {
    expect(refuses("sleep 5")).toBe(false);
    expect(refuses(`sleep ${LONGEST_PLAIN_SLEEP_SECONDS}`)).toBe(false);
    expect(refuses("sleep 0.5")).toBe(false);
  });
});

describe("reading pull requests through GraphQL", () => {
  it("refuses gh pr and gh issue view, list, checks and status, naming the REST form", () => {
    for (const sub of [
      "pr view 12",
      "pr list",
      "pr checks 12",
      "pr status",
      "issue view 7",
      "issue list",
    ]) {
      expect(reasonFor(`gh ${sub}`)).toContain("gh api repos/{owner}/{repo}/pulls");
    }
  });

  it("leaves gh pr create, gh pr edit of a body and gh api alone", () => {
    expect(refuses("gh pr create --draft --title x --body-file /tmp/b.md")).toBe(false);
    expect(refuses("gh pr edit 12 --body-file /tmp/b.md")).toBe(false);
    expect(refuses('gh api "repos/o/r/pulls?state=open"')).toBe(false);
  });
});

describe("breaking a stack through gh pr", () => {
  it("refuses moving a pull request's base and closing a layer with its branch", () => {
    expect(reasonFor("gh pr edit 12 --base main")).toContain("gh stack rebase");
    expect(refuses("gh pr edit 12 -B claude/other")).toBe(true);
    expect(refuses("gh pr close 12 --delete-branch")).toBe(true);
    expect(refuses("gh pr close 12 -d")).toBe(true);
  });

  it("leaves closing without deleting the branch alone", () => {
    expect(refuses("gh pr close 12 --comment superseded")).toBe(false);
  });
});

describe("gh stack, interactive", () => {
  it("refuses the forms that open a prompt or a TUI", () => {
    for (const command of [
      "gh stack view",
      "gh stack submit",
      "gh stack init",
      'gh stack add -Am "layer two"',
      "gh stack checkout",
      "gh stack switch",
      "gh stack modify",
    ]) {
      expect(reasonFor(command), command).toContain("gh stack view --json");
    }
  });

  it("leaves the non-interactive forms alone", () => {
    for (const command of [
      "gh stack view --json",
      "gh stack view --short",
      "gh stack submit --auto </dev/null",
      'gh stack add -Am "layer two" claude/layer-two </dev/null',
      "gh stack init claude/first",
      "gh stack checkout 42",
      "gh stack rebase",
      "gh stack push",
      "gh stack up",
    ]) {
      expect(refuses(command), command).toBe(false);
    }
  });
});

describe("an unnamed migration", () => {
  it("refuses db:generate without --name", () => {
    expect(reasonFor("pnpm db:generate")).toContain("--name=<kebab-slug>");
    expect(refuses("pnpm run db:generate")).toBe(true);
  });

  it("leaves a named migration alone", () => {
    expect(refuses("pnpm db:generate --name=add-boat-capacity")).toBe(false);
    expect(refuses("pnpm db:generate --name add-boat-capacity")).toBe(false);
  });
});

describe("an unnamed background agent", () => {
  it("refuses claude --bg without a name", () => {
    expect(reasonFor('claude --bg "pick up the manifest work"')).toContain("--name");
  });

  it("leaves a named one, and claude without --bg, alone", () => {
    expect(refuses('claude --bg --name "manifest follow-up" "pick up the manifest work"')).toBe(
      false,
    );
    expect(refuses('claude --bg -n manifest "pick up"')).toBe(false);
    expect(refuses("claude agents")).toBe(false);
  });
});
