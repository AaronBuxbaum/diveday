// Ratchets the size of the agent context every session loads before it reads a single
// line of code.
//
// `CLAUDE.md` imports `AGENTS.md`, so both are in every session's prompt in full — the
// main loop's and every subagent's alike — and so is the `description:` line of every
// skill and reviewer agent, since those are the listings a session picks from. Nothing
// else in this repository is paid for that unconditionally, and nothing was counting it.
//
// It rots in one specific way: a rule gets written where it is enforced, then its
// reasoning, then the incident that produced the reasoning, and a table cell becomes an
// essay. On 2026-08-27 the `pnpm check:repo` row was 2,553 words — a fifth of AGENTS.md,
// narrating 36 guards for a reader who at that moment wanted to know the command's name.
// Every one of those words was true, well-written, and worth keeping; none of it belonged
// in front of a session that had not yet gone red. It moved to
// docs/agents/repo-checks.md, and the row became a pointer.
//
// So this guard holds two lines. A **per-file ratchet** like check:copy's — a count may
// never rise, and a fall is banked with `--write` — which makes growth a decision somebody
// makes on purpose rather than one that accretes. And a **per-line cap**, because the
// ratchet alone cannot tell a table that grew a useful row from a cell that grew a
// history: one line may not carry more than LINE_WORD_CAP words. The fix for a red cap is
// never to compress the prose, which loses the reasoning that made it worth writing — it
// is to move the long half into `docs/` and leave a link, which is strictly better for
// the session that actually needs it, since that session arrives knowing what it is
// looking for.
//
// A third line holds what a session reads on demand: every page under docs/agents/ is one a red
// guard or a rule sends a session to, and the guard write-ups grew into one 1,374-line page that
// every failure pointed at. So no docs/agents page may pass AGENT_DOC_LINE_CAP lines; the ones
// already over it are banked under `docLines` and may only shrink.
//
// `--report <path>` writes the current numbers. `--write` banks a reduction and refuses to
// bank growth. Growth is not forbidden — documentation that may never grow is documentation
// that goes stale — but it is never silent: `--absorb "<why>"` raises a budget to the current
// count and records the reason and the date in the baseline, so a raise arrives in the diff
// with its justification attached instead of as a number that drifted.

import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { RATCHETS_PATH, ratchetFlags, readRatchet, writeRatchet } from "./ratchet.mjs";

const ROOT = process.cwd();

// Just above the longest line as of the extraction above (226 words, the `pnpm e2e` row).
// A cell that wants more than this is a document.
export const LINE_WORD_CAP = 240;

/** The most lines a page under docs/agents/ may hold: past it, split by topic and link. */
export const AGENT_DOC_LINE_CAP = 300;

// Roughly a word and a third per token for English prose with code spans; used only for
// the human-readable report, never for a threshold.
const TOKENS_PER_WORD = 1.35;

function words(text) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/**
 * The `description:` of a skill or agent — the part a session loads without asking. A YAML
 * block scalar (`description: |` or `>`) carries its text on the indented lines below the key.
 */
export function frontmatterDescription(contents) {
  const block = contents.match(/^---\n([\s\S]*?)\n---/);
  if (!block) return "";
  const lines = block[1].split("\n");
  const at = lines.findIndex((line) => /^description:/.test(line));
  if (at === -1) return "";
  const inline = lines[at].replace(/^description:\s*/, "");
  if (!/^[|>][-+]?$/.test(inline)) return inline;
  const continued = [];
  for (const line of lines.slice(at + 1)) {
    if (!/^\s/.test(line)) break;
    continued.push(line.trim());
  }
  return continued.join(" ");
}

/** The packages `pnpm-workspace.yaml` lets install agent skills (`skills: true`). */
export function skillInstallingPackages(workspaceYaml) {
  const found = [];
  let current = null;
  for (const line of workspaceYaml.split("\n")) {
    const key = line.match(/^ {2}(['"]?)([^'"\s][^'"]*?)\1:\s*$/);
    if (key) current = key[2];
    else if (!line.startsWith("    ")) current = null;
    if (current && /^ {4}skills:\s*true\s*$/.test(line)) found.push(current);
  }
  return found;
}

/**
 * The SKILL.md files of every skill a dependency installs on `pnpm install`. pnpm links each into
 * `.claude/skills/pnpm-<package>-<skill>`, gitignored, and every session lists its description
 * like one of ours. A package allowed to install skills but absent from node_modules throws: a
 * checkout without dependencies would otherwise measure light and bank the wrong number.
 */
export async function installedSkillFiles(root = ROOT) {
  const workspace = await readFile(path.join(root, "pnpm-workspace.yaml"), "utf8").catch(() => "");
  const files = [];
  for (const name of skillInstallingPackages(workspace)) {
    const dir = path.join(root, "node_modules", name, "skills");
    const skills = await readdir(dir).catch(() => {
      throw new Error(
        `context-budget: pnpm-workspace.yaml lets ${name} install skills, but ${path.relative(root, dir)} is missing — run \`pnpm install\` first, or set its \`skills: true\` to false`,
      );
    });
    for (const skill of skills.sort()) files.push(path.join(dir, skill, "SKILL.md"));
  }
  return files;
}

/** Whether a skill is invocable only by a human typing its name. */
export function isUserOnly(contents) {
  const block = contents.match(/^---\n([\s\S]*?)\n---/);
  return Boolean(block && /^disable-model-invocation:\s*true\s*$/m.test(block[1]));
}

/** Whether a `.claude/rules/*.md` file carries `paths:` frontmatter, and so loads on demand. */
export function isPathScoped(contents) {
  const block = contents.match(/^---\n([\s\S]*?)\n---/);
  return Boolean(block && /^paths:/m.test(block[1]));
}

/**
 * The directories under `relative`, following symlinks. Many of `.claude/skills/` are links into
 * `.agents/skills/`, and a `Dirent` reports a link as a link, not a directory — filtering on
 * `isDirectory()` alone left every imported skill's description out of the count. A `pnpm-*`
 * directory is one pnpm wrote on install for a dependency's skills; `installedSkillFiles` reads
 * those from node_modules.
 */
export async function listDirs(root, relative) {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  const dirs = [];
  for (const entry of entries) {
    if (entry.name.startsWith("pnpm-")) continue;
    if (entry.isDirectory()) dirs.push(entry.name);
    else if (entry.isSymbolicLink()) {
      const target = await stat(path.join(root, relative, entry.name)).catch(() => null);
      if (target?.isDirectory()) dirs.push(entry.name);
    }
  }
  return dirs.sort();
}

/**
 * Every `.claude/rules/*.md`, recursively, with its word count and whether it is path-scoped.
 * A scoped rule is paid for only by the session that reads a matching file; an unscoped one is
 * loaded at launch beside AGENTS.md, so it belongs in the budget.
 */
export async function rules(root = ROOT) {
  const dir = path.join(root, ".claude/rules");
  const found = [];
  async function walk(relative) {
    let entries;
    try {
      entries = await readdir(path.join(dir, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const next = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(next);
      else if (entry.name.endsWith(".md")) {
        const contents = await readFile(path.join(dir, next), "utf8");
        found.push({
          file: `.claude/rules/${next}`,
          words: words(contents),
          scoped: isPathScoped(contents),
        });
      }
    }
  }
  await walk("");
  return found;
}

/** Every file whose full text or description reaches a session unconditionally. */
export async function measure(root = ROOT) {
  const measured = {};

  for (const file of ["CLAUDE.md", "AGENTS.md"]) {
    measured[file] = words(await readFile(path.join(root, file), "utf8"));
  }

  // A rule without `paths:` is AGENTS.md by another name — loaded at launch, in full.
  let unscopedRules = 0;
  for (const rule of await rules(root)) {
    if (!rule.scoped) unscopedRules += rule.words;
  }
  measured[".claude/rules/*.md (without paths: frontmatter)"] = unscopedRules;

  let skillDescriptions = 0;
  const skillFiles = (await listDirs(root, ".claude/skills")).map((dir) =>
    path.join(root, ".claude/skills", dir, "SKILL.md"),
  );
  for (const file of [...skillFiles, ...(await installedSkillFiles(root))]) {
    const contents = await readFile(file, "utf8");
    // A user-only skill (`disable-model-invocation: true`) is kept out of the model's listing
    // entirely: only a human typing its name reaches it, so its description costs no session.
    if (isUserOnly(contents)) continue;
    skillDescriptions += words(frontmatterDescription(contents));
  }
  measured[".claude/skills/*/SKILL.md (description lines)"] = skillDescriptions;

  let agentDescriptions = 0;
  for (const file of (await readdir(path.join(root, ".claude/agents"))).sort()) {
    if (!file.endsWith(".md")) continue;
    const contents = await readFile(path.join(root, ".claude/agents", file), "utf8");
    agentDescriptions += words(frontmatterDescription(contents));
  }
  measured[".claude/agents/*.md (description lines)"] = agentDescriptions;

  return measured;
}

/** Repository-only estimates, not observed runtime or billed tokens. */
export async function providerProfiles(root = ROOT) {
  const measured = await measure(root);
  let canonical = 0;
  const canonicalFiles = (await listDirs(root, ".agents/skills")).map((dir) =>
    path.join(root, ".agents/skills", dir, "SKILL.md"),
  );
  for (const file of [...canonicalFiles, ...(await installedSkillFiles(root))]) {
    const contents = await readFile(file, "utf8");
    // Other hosts may list user-only skills; include all descriptions conservatively.
    canonical += words(frontmatterDescription(contents));
  }
  return {
    claude: Object.values(measured).reduce((sum, value) => sum + value, 0),
    codex: measured["AGENTS.md"] + canonical,
    other: measured["AGENTS.md"] + canonical,
    excludes:
      "Host/global prompts, tool schemas, plugins, memory, on-demand bodies and actual cache usage",
  };
}

/** Lines over the cap, as `{ file, line, words, preview }`. */
export async function overlongLines(root = ROOT, cap = LINE_WORD_CAP) {
  const found = [];
  for (const file of ["CLAUDE.md", "AGENTS.md"]) {
    const lines = (await readFile(path.join(root, file), "utf8")).split("\n");
    lines.forEach((text, index) => {
      const count = words(text);
      if (count > cap) {
        found.push({ file, line: index + 1, words: count, preview: text.trim().slice(0, 80) });
      }
    });
  }
  return found;
}

/** Every page under docs/agents/ over `cap` lines, `{ file: lines }`. */
export async function longAgentDocs(root = ROOT, cap = AGENT_DOC_LINE_CAP) {
  const found = {};
  const walk = async (relative) => {
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      const file = `${relative}/${entry.name}`;
      if (entry.isDirectory()) await walk(file);
      else if (entry.name.endsWith(".md")) {
        const lines = (await readFile(path.join(root, file), "utf8")).split("\n").length - 1;
        if (lines > cap) found[file] = lines;
      }
    }
  };
  await walk("docs/agents");
  return found;
}

/** A page over the cap that is not banked, or grew past its banked count. */
export function docLineProblems(long, banked, cap = AGENT_DOC_LINE_CAP) {
  return Object.entries(long)
    .filter(([file, lines]) => lines > (banked[file] ?? cap))
    .map(
      ([file, lines]) =>
        `${file}: ${lines} lines, over ${file in banked ? `its banked ${banked[file]}` : `the ${cap}-line cap for a docs/agents page`}. A session that lands here wanted one section: split the page by topic into files that link each other, and point the guard or rule at the one it means.`,
    );
}

async function main() {
  const args = process.argv.slice(2);
  const reportPath = args.includes("--report") ? args[args.indexOf("--report") + 1] : null;
  const write = args.includes("--write");
  const { absorb } = ratchetFlags(args);

  const measured = await measure();
  const profiles = await providerProfiles();
  console.log(
    `provider estimates (words): Claude ${profiles.claude}; Codex ${profiles.codex}; other ${profiles.other}. Excludes: ${profiles.excludes}.`,
  );
  const baseline = (await readRatchet(ROOT, "context-budget")) ?? {};
  const budgets = baseline.budgets ?? {};

  const total = Object.values(measured).reduce((sum, count) => sum + count, 0);
  const budgetTotal = Object.values(budgets).reduce((sum, count) => sum + count, 0);

  if (reportPath) {
    const rows = Object.entries(measured)
      .sort((a, b) => b[1] - a[1])
      .map(([file, count]) => `| ${file} | ${count} | ${budgets[file] ?? "-"} |`);
    await writeFile(
      path.join(ROOT, reportPath),
      `# Repository Claude startup estimate\n\n` +
        `Total ${total} words (~${Math.round((total * TOKENS_PER_WORD) / 100) * 100} tokens), ` +
        `budget ${budgetTotal}.\n\n` +
        `| File | Words | Budget |\n| --- | --- | --- |\n${rows.join("\n")}\n`,
    );
    console.log(`context-budget: wrote ${reportPath}`);
  }

  if (absorb !== null) {
    if (!absorb) {
      console.error(
        'context-budget: --absorb needs a reason — `--absorb "new switching-guide row"`. The reason is the whole point: it is what a reader sees in the diff when the budget moves.',
      );
      process.exit(1);
    }
    const raised = Object.entries(measured).filter(
      ([file, count]) => count > (budgets[file] ?? Number.POSITIVE_INFINITY),
    );
    await writeRatchet(ROOT, "context-budget", {
      ...baseline,
      budgets: { ...budgets, ...Object.fromEntries(raised) },
      raises: [
        ...(baseline.raises ?? []),
        {
          why: absorb,
          files: Object.fromEntries(
            raised.map(([file, count]) => [file, `${budgets[file]} -> ${count}`]),
          ),
        },
      ],
    });
    console.log(
      raised.length > 0
        ? `context-budget: raised ${raised.map(([file, count]) => `${file} -> ${count}`).join(", ")} (${absorb})`
        : "context-budget: nothing over budget to raise",
    );
    process.exit(0);
  }

  const long = await longAgentDocs();
  const bankedDocs = baseline.docLines ?? {};

  if (write) {
    // Only a banked page is re-banked: a page newly over the cap is split, never banked.
    const docLines = Object.fromEntries(
      Object.entries(long)
        .filter(([file]) => file in bankedDocs)
        .map(([file, lines]) => [file, Math.min(lines, bankedDocs[file])]),
    );
    const next = {};
    for (const [file, count] of Object.entries(measured)) {
      // A ratchet only ever turns one way: bank the fall, never the growth.
      next[file] = Math.min(count, budgets[file] ?? count);
    }
    await writeRatchet(ROOT, "context-budget", { ...baseline, budgets: next, docLines });
    const banked = Object.entries(next).filter(([file, count]) => count < (budgets[file] ?? count));
    console.log(
      banked.length > 0
        ? `context-budget: banked ${banked.map(([file, count]) => `${file} -> ${count}`).join(", ")}`
        : "context-budget: nothing to bank",
    );
    process.exit(0);
  }

  const problems = [];

  for (const [file, count] of Object.entries(measured)) {
    const budget = budgets[file];
    if (budget === undefined) {
      problems.push(
        `${file}: no entry in ${RATCHETS_PATH}'s context-budget section — every always-loaded surface needs a budget; run \`node scripts/check-context-budget.mjs --write\` once you have decided what it should be`,
      );
      continue;
    }
    if (count > budget) {
      problems.push(
        `${file}: ${count} words, over its ${budget}-word budget by ${count - budget}. Every session pays for this file in full. Move the long half into docs/ and leave a link, or delete what stopped being true — do not compress the prose, which costs the reasoning and saves little.`,
      );
    }
  }

  problems.push(...docLineProblems(long, bankedDocs));
  for (const file of Object.keys(bankedDocs)) {
    if (!(file in long)) {
      problems.push(
        `${file}: at or under the ${AGENT_DOC_LINE_CAP}-line cap now, or gone — drop it from docLines (\`node scripts/check-context-budget.mjs --write\`)`,
      );
    }
  }

  for (const line of await overlongLines()) {
    problems.push(
      `${line.file}:${line.line}: one line carries ${line.words} words (cap ${LINE_WORD_CAP}) — "${line.preview}...". A table cell this long is a document: move the reasoning to docs/agents/ and leave a pointer, the way the check:repo row did.`,
    );
  }

  if (problems.length > 0) {
    console.error(`Agent context over budget:\n${problems.map((item) => `- ${item}`).join("\n")}`);
    process.exit(1);
  }

  const slack = budgetTotal - total;
  console.log(
    `context-budget: ${total} words in repository Claude startup estimate (~${Math.round((total * TOKENS_PER_WORD) / 100) * 100} tokens)` +
      `${slack > 0 ? `, ${slack} under budget — bank it with --write` : ", at budget"}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
