import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  duplicatedRouteRows,
  gitignoredPaths,
  linkedSkillProblems,
  missingDocPaths,
  missingModulePaths,
  restatedAgentPins,
  reviewerWithoutDroppedList,
  vendoredSkillProblems,
} from "./agent-layer.mjs";
import { findLaunchProblems, packageManagerIn } from "./mcp-launch-guard.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every path this repository actually ships, so a fixture cannot invent one. */
const realExists = (command) => existsSync(path.resolve(ROOT, command));

/** A launch config that passes, so each case below breaks exactly one thing. */
const goodLaunch = {
  configurations: [
    { name: "diveday-dev", runtimeExecutable: "pnpm", runtimeArgs: ["dev"], port: 3000 },
  ],
};

const problemsFor = (mcpServers, launch = goodLaunch, exists = () => true) =>
  findLaunchProblems({ mcp: { mcpServers }, launch, exists });

describe("the package-manager launch guard", () => {
  it("passes the tree as it stands", () => {
    const mcp = JSON.parse(readFileSync(path.join(ROOT, ".mcp.json"), "utf8"));
    const launch = JSON.parse(readFileSync(path.join(ROOT, ".claude/launch.json"), "utf8"));
    expect(findLaunchProblems({ mcp, launch, exists: realExists })).toEqual([]);
  });

  it("accepts a binary invoked directly", () => {
    expect(problemsFor({ playwright: { command: "./node_modules/.bin/playwright-mcp" } })).toEqual(
      [],
    );
  });

  it("ignores an http server, which has no command line to corrupt", () => {
    expect(problemsFor({ vercel: { type: "http", url: "https://mcp.vercel.com" } })).toEqual([]);
  });

  // 1. The executable is not the whole story — what writes to stdout is the
  //    command line, and these are the forms that route around a `command` test.
  it.each([
    ["a bare package manager", { command: "pnpm", args: ["playwright-mcp"] }],
    ["a shell wrapper", { command: "sh", args: ["-c", "pnpm playwright-mcp"] }],
    ["env", { command: "/usr/bin/env", args: ["pnpm", "exec", "x"] }],
    ["an absolute path to one", { command: "/usr/local/bin/npx", args: ["x"] }],
    ["a nested one deep in a shell line", { command: "bash", args: ["-lc", "cd . && npm run x"] }],
  ])("refuses %s", (_name, server) => {
    const problems = problemsFor({ broken: server });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/corrupt the JSON-RPC stream/);
  });

  // 2. Spellings the original regex missed: the Windows suffixes, and the
  //    launchers that ship beside the four it knew about.
  it.each(["pnpm.cmd", "pnpx", "bunx", "bun", "corepack", "yarn", "npm.exe"])(
    "knows %s is a package manager",
    (name) => {
      expect(packageManagerIn(name)).toBeTruthy();
      expect(problemsFor({ broken: { command: name, args: ["x"] } })).toHaveLength(1);
    },
  );

  it("does not mistake a binary whose name merely contains one", () => {
    expect(packageManagerIn("pnpm-lock")).toBeUndefined();
    expect(packageManagerIn("./node_modules/.bin/npm-check-updates")).toBeUndefined();
    expect(problemsFor({ ok: { command: "./node_modules/.bin/npm-check-updates" } })).toEqual([]);
  });

  // 3. The existence check used to fire only on a literal "./node_modules/"
  //    prefix, which is the half of the original bug that let one server never
  //    once start.
  it.each([
    "./node_modules/.bin/missing",
    "node_modules/.bin/missing",
    "/opt/tools/missing",
    "../sibling/missing",
  ])("refuses %s when it does not exist", (command) => {
    const problems = problemsFor({ broken: { command } }, goodLaunch, () => false);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/which does not exist/);
  });

  it("leaves a bare name to PATH rather than looking for a file", () => {
    expect(problemsFor({ ok: { command: "next-devtools-mcp" } }, goodLaunch, () => false)).toEqual(
      [],
    );
  });

  // The launch-config rule: going through a package manager is fine there,
  // because a launch configuration's stdout is nobody's protocol channel — but
  // only while readiness is a port probe rather than a line read off it.
  it("accepts a launch configuration that declares its port", () => {
    expect(problemsFor({}, goodLaunch)).toEqual([]);
  });

  it("refuses a launch configuration that runs pnpm with no port to wait on", () => {
    const problems = problemsFor(
      {},
      {
        configurations: [{ name: "diveday-dev", runtimeExecutable: "pnpm", runtimeArgs: ["dev"] }],
      },
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/without a `port`/);
  });

  it("reads a package manager out of a shell line in runtimeArgs too", () => {
    const problems = problemsFor(
      {},
      {
        configurations: [
          {
            name: "diveday-dev-local",
            runtimeExecutable: "sh",
            runtimeArgs: ["-c", "DATABASE_URL= pnpm dev --port 3200"],
          },
        ],
      },
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/without a `port`/);
  });
});

describe("skills linked in from .agents/skills", () => {
  it("leaves alone a link and a lock entry that agree", () => {
    expect(linkedSkillProblems(["tdd", "triage"], ["triage", "tdd"])).toEqual([]);
  });

  it("refuses a link with no lock entry, and a lock entry with no link", () => {
    const problems = linkedSkillProblems(["tdd", "stray"], ["tdd", "orphan"]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain(".claude/skills/stray is linked in");
    expect(problems[1]).toContain('"orphan" is locked');
  });
});

describe("local overrides of vendored skills", () => {
  it("passes a skill that carries the local wording", () => {
    expect(vendoredSkillProblems({ triage: "read the Agent skills section of CLAUDE.md" })).toEqual(
      [],
    );
  });

  it("refuses a skill a sync gave back the upstream setup command", () => {
    const problems = vendoredSkillProblems({
      "to-spec": "If not, tell the user to run `/setup-matt-pocock-skills`.",
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(".agents/skills/to-spec/SKILL.md");
  });

  it("refuses a pinned skill a sync gave back a Claude-only invocation, only in the named skills", () => {
    const upstream = "Resolved by a subagent that calls the Skill tool with research.";
    expect(vendoredSkillProblems({ wayfinder: upstream })).toHaveLength(1);
    expect(vendoredSkillProblems({ "to-spec": upstream })).toEqual([]);
    expect(
      vendoredSkillProblems({
        "implement-spec": "read the section, which points at `docs/agents/issue-tracker.md`.",
      }),
    ).toHaveLength(1);
  });

  it("refuses an owner-typed vendored skill a sync made model-invocable again", () => {
    const owned = "---\nname: wizard\ndescription: d\ndisable-model-invocation: true\n---\n";
    expect(vendoredSkillProblems({ wizard: owned })).toEqual([]);
    const problems = vendoredSkillProblems({ wizard: "---\nname: wizard\ndescription: d\n---\n" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("lacks `disable-model-invocation: true`");
    expect(vendoredSkillProblems({ tdd: "---\nname: tdd\n---\n" })).toHaveLength(1);
    expect(vendoredSkillProblems({ grilling: "---\nname: grilling\n---\n" })).toEqual([]);
  });

  it("refuses a skill a sync gave back an upstream description that overlaps another", () => {
    const problems = vendoredSkillProblems({
      handoff:
        "description: Compact the current conversation into a handoff document for another agent to pick up.",
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("claude-handoff");
  });
});

describe("the handoff docs' paths", () => {
  const exists = (relative) =>
    ["src/db/schema", "e2e/fixtures.ts", "src/app/s/[shopSlug]/page.tsx"].includes(relative);

  it("names a backticked path that resolves to nothing", () => {
    expect(missingDocPaths("After editing `src/db/schema.ts`, run it.", exists)).toEqual([
      "src/db/schema.ts",
    ]);
  });

  it("leaves alone a directory, a module specifier, a dynamic segment and a line number", () => {
    const text =
      "Edit `src/db/schema/`, import `e2e/fixtures`, open `src/app/s/[shopSlug]/page.tsx:12`.";
    expect(missingDocPaths(text, exists)).toEqual([]);
  });

  it("leaves alone globs, placeholders and examples", () => {
    const text = "`src/**/x.ts`, `src/app/<feature>/page.tsx`, `src/lib/example.ts`, `src/a/…`";
    expect(missingDocPaths(text, exists)).toEqual([]);
  });

  it("leaves alone a line that tells history, so a doc can say where a file used to be", () => {
    for (const line of [
      "the 8,700-line file (until 2026-10-07 `src/db/schema.ts`, now a directory)",
      "Before the guard (`scripts/check-soft-delete.mjs`) was deleted, it ran",
      "`src/components/MarketingNav.tsx` (was the nav) is now a view",
    ]) {
      expect(missingDocPaths(line, exists)).toEqual([]);
    }
  });

  it("reads a feature README's bare file names against its own module (issue #2755)", () => {
    const moduleExists = (relative) =>
      [
        "src/features/day/today/today.ts",
        "src/features/day/today/index.ts",
        "src/db/schema",
      ].includes(relative);
    const text =
      "`today.ts` holds the queue, `index.ts` is the door, `queue.ts` drains it, and `src/db/schema/` stays put.";
    expect(missingModulePaths(text, "src/features/day/today", moduleExists)).toEqual(["queue.ts"]);
  });

  it("names a missing repo path in a feature README, as in any handoff doc", () => {
    expect(
      missingModulePaths("Read `src/db/nothing.ts`.", "src/features/day/today", () => false),
    ).toEqual(["src/db/nothing.ts"]);
  });

  it("leaves alone a README's placeholders and globs", () => {
    const text = "`staff/<namespace>.json`, `*.test.ts`, `example.ts`";
    expect(missingModulePaths(text, "src/features/day/today", () => false)).toEqual([]);
  });

  it("counts a gitignored output as named, whether or not this checkout has made it yet", () => {
    // `e2e/screenshots/` exists only after a local capture run, so CI's fresh clone lacks it.
    expect([...gitignoredPaths(ROOT, ["e2e/screenshots/", "src/db/schema.ts"])]).toEqual([
      "e2e/screenshots/",
    ]);
    expect(gitignoredPaths(ROOT, [])).toEqual(new Set());
  });

  it("passes the tree as it stands", () => {
    // The guard itself reads every handoff doc; this pins the two files the review named, under
    // the guard's own rule: missing on disk and not a gitignored output.
    for (const file of ["docs/agents/working-rules.md", ".claude/skills/marketing-page/SKILL.md"]) {
      const contents = readFileSync(path.join(ROOT, file), "utf8");
      const missing = missingDocPaths(contents, (relative) =>
        existsSync(path.join(ROOT, relative)),
      );
      const ignored = gitignoredPaths(ROOT, missing);
      expect(missing.filter((token) => !ignored.has(token))).toEqual([]);
    }
  });
});

// Canonical skill trees must also cover non-Claude providers.
import { providerSkillProblems } from "./agent-layer.mjs";

describe("canonical provider skills", () => {
  it("rejects missing mirrors and divergent copies", () => {
    expect(providerSkillProblems(["verify"], { verify: false })).toHaveLength(1);
    expect(providerSkillProblems(["verify"], {})).toHaveLength(1);
  });
  it("accepts resolved canonical mirrors", () => {
    expect(providerSkillProblems(["verify"], { verify: true })).toEqual([]);
  });
});

describe("a reviewer's model and effort live only in its frontmatter", () => {
  it("refuses a document that names a model, an effort or the strongest model", () => {
    expect(restatedAgentPins("README.md", "the reviewers run on `model: sonnet`")).toHaveLength(1);
    expect(restatedAgentPins("README.md", "a scout at effort: low")).toHaveLength(1);
    expect(
      restatedAgentPins(
        "README.md",
        "line one\nthe two required reviewers name the strongest model",
      ),
    ).toEqual([expect.stringContaining("README.md:2:")]);
  });

  it("leaves a pointer at the frontmatter and an unrelated model alone", () => {
    expect(
      restatedAgentPins("README.md", "Each agent's frontmatter pins its model and effort."),
    ).toEqual([]);
    expect(restatedAgentPins("README.md", "the seat model walks the dock")).toEqual([]);
  });

  it("finds no restated pin in the repository's agent documents", () => {
    const files = [".claude/skills/README.md", "AGENTS.md", "AGENTS.subagent.md"];
    const problems = files.flatMap((file) =>
      restatedAgentPins(file, readFileSync(path.join(ROOT, file), "utf8")),
    );
    expect(problems).toEqual([]);
  });
});

describe("a route-map row lives in AGENTS.md or route-map.md, not both", () => {
  const agents = "| You need | Go to |\n| --- | --- |\n| Staff surfaces | `src/app/shop/` |\n";

  it("refuses a row whose need appears in both tables", () => {
    const full = "| You need | Go to |\n| --- | --- |\n| Staff surfaces | elsewhere |\n";
    expect(duplicatedRouteRows(agents, full)).toEqual([
      expect.stringContaining('the row "Staff surfaces" is also in AGENTS.md'),
    ]);
  });

  it("leaves the shared header row and distinct needs alone", () => {
    const full = "| You need | Go to |\n| --- | --- |\n| DB client | `src/db/client.ts` |\n";
    expect(duplicatedRouteRows(agents, full)).toEqual([]);
  });
});

describe("a reviewer ends with what it dropped", () => {
  it("refuses a reviewer definition with no Dropped list", () => {
    expect(reviewerWithoutDroppedList("security-reviewer", "Report findings by severity.")).toEqual(
      [expect.stringContaining(".claude/agents/security-reviewer.md: a reviewer ends its report")],
    );
  });

  it("leaves a reviewer that carries one, and the Explore scout, alone", () => {
    expect(
      reviewerWithoutDroppedList("design-critic", "**Dropped**: end the report with…"),
    ).toEqual([]);
    expect(reviewerWithoutDroppedList("Explore", "Read-only scout.")).toEqual([]);
    expect(reviewerWithoutDroppedList("poteto-agent", "Writes code.")).toEqual([]);
  });

  it("asks a receipt reviewer to cite the rubric its receipt hook checks", () => {
    const receipt = ["referee-reviewer"];
    expect(reviewerWithoutDroppedList("referee-reviewer", "**Dropped**: …", receipt)).toEqual([
      expect.stringContaining("docs/agents/review-rubric.md"),
    ]);
    expect(
      reviewerWithoutDroppedList(
        "referee-reviewer",
        "in the shape of `docs/agents/review-rubric.md`",
        receipt,
      ),
    ).toEqual([]);
  });
});
