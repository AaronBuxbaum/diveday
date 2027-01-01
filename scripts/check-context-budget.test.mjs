import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  budgetProblems,
  frontmatterDescription,
  installedSkillFiles,
  isPathScoped,
  isUserOnly,
  LINE_WORD_CAP,
  listDirs,
  measure,
  overlongLines,
  providerProfiles,
  rules,
  skillInstallingPackages,
} from "./check-context-budget.mjs";

/**
 * What this check has to get right is *what counts as always loaded*. A skill's
 * body is paid for only by the session that opens it; its `description:` line is
 * paid for by every session that merely exists, which is why one belongs in the
 * budget and the other must stay out of it. Counting a skill's body would make the
 * number huge, meaningless, and impossible to act on — the opposite of a ratchet.
 */

async function fixture({ agents = "", claude = "", skill = "", agent = "" } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "context-budget-"));
  await writeFile(path.join(root, "AGENTS.md"), agents);
  await writeFile(path.join(root, "CLAUDE.md"), claude);
  await mkdir(path.join(root, ".claude/skills/example"), { recursive: true });
  await writeFile(path.join(root, ".claude/skills/example/SKILL.md"), skill);
  await mkdir(path.join(root, ".claude/agents"), { recursive: true });
  await writeFile(path.join(root, ".claude/agents/reviewer.md"), agent);
  return root;
}

const SKILL = `---
name: example
description: three words here
---

# A body nobody pays for unless they open it

${Array(200).fill("body").join(" ")}
`;

const AGENT = `---
name: reviewer
description: two words
---

Instructions that only load when the agent runs.
`;

describe("what counts as always-loaded context", () => {
  it("counts a skill's description and not the body underneath it", async () => {
    const root = await fixture({ skill: SKILL, agent: AGENT });
    const measured = await measure(root);
    expect(measured[".claude/skills/*/SKILL.md (description lines)"]).toBe(3);
    expect(measured[".claude/agents/*.md (description lines)"]).toBe(2);
  });

  /**
   * Many of `.claude/skills/` are symlinks into `.agents/skills/`. A `Dirent` reports a link
   * as a link, so an `isDirectory()` filter skipped every imported skill and the budget read
   * about 500 words light.
   */
  it("counts a skill linked in from .agents/skills like one that lives in .claude/skills", async () => {
    const root = await fixture({ skill: SKILL, agent: AGENT });
    await mkdir(path.join(root, ".agents/skills/imported"), { recursive: true });
    await writeFile(
      path.join(root, ".agents/skills/imported/SKILL.md"),
      "---\nname: imported\ndescription: four more words here\n---\n\nbody\n",
    );
    await symlink(
      path.join("..", "..", ".agents/skills/imported"),
      path.join(root, ".claude/skills/imported"),
    );
    // pnpm links a dependency's skill here on install; installedSkillFiles counts it.
    await mkdir(path.join(root, "node_modules/drizzle-kit/skills/drizzle"), { recursive: true });
    await symlink(
      path.join("..", "..", "node_modules/drizzle-kit/skills/drizzle"),
      path.join(root, ".claude/skills/drizzle"),
    );
    await writeFile(
      path.join(root, "pnpm-workspace.yaml"),
      "permissions:\n  drizzle-kit:\n    skills: true\n",
    );
    await writeFile(
      path.join(root, "node_modules/drizzle-kit/skills/drizzle/SKILL.md"),
      "---\nname: drizzle\ndescription: one\n---\n",
    );
    // A package not allowed to install skills gets no exemption.
    await mkdir(path.join(root, "node_modules/other/skills/rogue"), { recursive: true });
    await writeFile(
      path.join(root, "node_modules/other/skills/rogue/SKILL.md"),
      "---\nname: rogue\ndescription: two words\n---\n",
    );
    await symlink(
      path.join("..", "..", "node_modules/other/skills/rogue"),
      path.join(root, ".claude/skills/rogue"),
    );
    // A dangling link is not a skill and must not throw.
    await symlink(path.join(root, "nowhere"), path.join(root, ".claude/skills/broken"));

    expect(await listDirs(root, ".claude/skills")).toEqual(["example", "imported", "rogue"]);
    const measured = await measure(root);
    expect(measured[".claude/skills/*/SKILL.md (description lines)"]).toBe(10);
  });

  it("counts a skill a dependency installs, which every session lists like one of ours", async () => {
    const root = await fixture({ skill: SKILL, agent: AGENT });
    await writeFile(
      path.join(root, "pnpm-workspace.yaml"),
      "permissions:\n  esbuild:\n    build: true\n  drizzle-kit:\n    skills: true\n",
    );
    await expect(measure(root)).rejects.toThrow("node_modules/drizzle-kit/skills is missing");
    await mkdir(path.join(root, "node_modules/drizzle-kit/skills/drizzle"), { recursive: true });
    await writeFile(
      path.join(root, "node_modules/drizzle-kit/skills/drizzle/SKILL.md"),
      "---\nname: drizzle\ndescription: five words from a dependency\n---\n",
    );
    expect(await installedSkillFiles(root)).toHaveLength(1);
    expect((await measure(root))[".claude/skills/*/SKILL.md (description lines)"]).toBe(8);
    await mkdir(path.join(root, ".agents/skills"), { recursive: true });
    expect((await providerProfiles(root)).codex).toBe(5);
  });

  it("reads which packages may install skills from pnpm-workspace.yaml", () => {
    const yaml =
      "patchedDependencies:\n  next@16.5.1: patches/next.patch\n\npermissions:\n  '@scope/kit':\n    build: true\n    skills: true\n  esbuild:\n    build: true\n  drizzle-kit:\n    skills: true\n";
    expect(skillInstallingPackages(yaml)).toEqual(["@scope/kit", "drizzle-kit"]);
    expect(skillInstallingPackages("")).toEqual([]);
  });

  it("counts a description written as a YAML block scalar", () => {
    expect(
      frontmatterDescription("---\ndescription: |\n    four words in block\nname: x\n---\n"),
    ).toBe("four words in block");
    expect(frontmatterDescription("---\ndescription: >-\n  two\n  lines\n---\n")).toBe("two lines");
    expect(frontmatterDescription("---\ndescription: inline\n---\n")).toBe("inline");
  });

  it("leaves out a user-only skill, whose description never reaches the model", async () => {
    const root = await fixture({ skill: SKILL, agent: AGENT });
    await mkdir(path.join(root, ".claude/skills/manual"), { recursive: true });
    await writeFile(
      path.join(root, ".claude/skills/manual/SKILL.md"),
      "---\nname: manual\ndescription: many words a human reads in the slash menu\ndisable-model-invocation: true\n---\n",
    );
    expect(isUserOnly("---\ndisable-model-invocation: true\n---\n")).toBe(true);
    expect(isUserOnly("---\nname: x\n---\ndisable-model-invocation: true\n")).toBe(false);
    expect((await measure(root))[".claude/skills/*/SKILL.md (description lines)"]).toBe(3);
  });

  it("counts AGENTS.md and CLAUDE.md in full — a session gets both whether it wants them or not", async () => {
    const root = await fixture({
      agents: "one two three four five",
      claude: "@AGENTS.md",
      skill: SKILL,
      agent: AGENT,
    });
    const measured = await measure(root);
    expect(measured["AGENTS.md"]).toBe(5);
    expect(measured["CLAUDE.md"]).toBe(1);
  });
});

describe("what a rules file costs", () => {
  const scoped = `---\npaths:\n  - "src/db/**"\n---\n\n${Array(40).fill("rule").join(" ")}\n`;
  const unscoped = `# Always\n\n${Array(7).fill("word").join(" ")}\n`;

  it("tells a path-scoped rule from one loaded at launch", () => {
    expect(isPathScoped(scoped)).toBe(true);
    expect(isPathScoped(unscoped)).toBe(false);
    expect(isPathScoped("---\nname: x\n---\nbody")).toBe(false);
  });

  it("counts only the unscoped rules toward the budget, and lists both kinds", async () => {
    const root = await fixture({ skill: SKILL, agent: AGENT });
    await mkdir(path.join(root, ".claude/rules/nested"), { recursive: true });
    await writeFile(path.join(root, ".claude/rules/db.md"), scoped);
    await writeFile(path.join(root, ".claude/rules/nested/always.md"), unscoped);

    const listed = await rules(root);
    expect(listed.map((rule) => [rule.file, rule.scoped])).toEqual([
      [".claude/rules/db.md", true],
      [".claude/rules/nested/always.md", false],
    ]);
    const measured = await measure(root);
    expect(measured[".claude/rules/*.md (without paths: frontmatter)"]).toBe(9);
  });

  it("measures zero when there is no rules directory at all", async () => {
    const root = await fixture({ skill: SKILL, agent: AGENT });
    expect(await rules(root)).toEqual([]);
    expect((await measure(root))[".claude/rules/*.md (without paths: frontmatter)"]).toBe(0);
  });
});

describe("the per-line cap", () => {
  /**
   * The shape the cap exists for: the `pnpm check:repo` row, which reached 2,553
   * words on one line before it moved to docs/agents/repo-checks.md. A whole-file
   * ratchet cannot see that — a table that grew one useful row and a cell that grew
   * a history look identical in a word count.
   */
  it("names the line and its width when one cell has become a document", async () => {
    const root = await fixture({
      agents: `| \`pnpm check\` | short |\n| \`pnpm check:repo\` | ${Array(LINE_WORD_CAP + 10)
        .fill("reason")
        .join(" ")} |\n`,
    });
    const [found, ...rest] = await overlongLines(root);
    expect(rest).toEqual([]);
    expect(found.line).toBe(2);
    expect(found.words).toBeGreaterThan(LINE_WORD_CAP);
  });

  it("leaves a long table of ordinary rows alone", async () => {
    const root = await fixture({
      agents: Array(50)
        .fill(`| \`pnpm something\` | ${Array(30).fill("word").join(" ")} |`)
        .join("\n"),
    });
    expect(await overlongLines(root)).toEqual([]);
  });
});

it("reports a separate canonical provider profile including user-only listings", async () => {
  const root = await fixture({ agents: "one two", claude: "three", skill: SKILL });
  await mkdir(path.join(root, ".agents/skills/demo"), { recursive: true });
  await writeFile(path.join(root, ".agents/skills/demo/SKILL.md"), SKILL);
  const profiles = await providerProfiles(root);
  expect(profiles.codex).toBe(5);
  expect(profiles.excludes).toContain("cache");
});

describe("budgetProblems", () => {
  it("refuses a surface over its budget and a long page, and passes within", () => {
    const budgets = { "AGENTS.md": 10 };
    expect(budgetProblems({ "AGENTS.md": 11 }, { "docs/agents/a.md": 400 }, budgets)).toHaveLength(
      2,
    );
    expect(budgetProblems({ "AGENTS.md": 10 }, {}, budgets)).toEqual([]);
  });
});
