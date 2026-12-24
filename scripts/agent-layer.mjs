/**
 * The pure halves of `scripts/check-agents.mjs`, which runs top to bottom on import and so
 * cannot be tested by importing it, plus the one git question its doc-path rule asks.
 */
import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

/**
 * A skill vendored under `.agents/skills/` is linked into `.claude/skills/`, and
 * `skills-lock.json` names where it came from. Each side without the other is drift: a link
 * with no lock entry has no source to update from, and a lock entry with no link is a skill
 * no session can load.
 */
export function linkedSkillProblems(linked, locked) {
  const problems = [];
  for (const name of linked)
    if (!locked.includes(name))
      problems.push(
        `skills-lock.json: .claude/skills/${name} is linked in from .agents/skills/ but has no lock entry naming its source`,
      );
  for (const name of locked)
    if (!linked.includes(name))
      problems.push(
        `skills-lock.json: "${name}" is locked but .claude/skills/${name} is not a link to .agents/skills/${name}`,
      );
  return problems;
}

/**
 * Lines a vendored skill carries from its upstream pack that are wrong here, each with the
 * local wording that replaced it. A sync from `skills-lock.json`'s source rewrites the files
 * under `.agents/skills/` and brings the upstream line back; this refusal is what notices.
 * `skills` limits an entry to the named skills; without it the phrase is refused everywhere.
 * An entry with `required` instead of `phrase` names a line its skills must keep.
 */
export const VENDORED_SKILL_OVERRIDES = [
  {
    required: "disable-model-invocation: true",
    skills: ["wizard", "tdd"],
    fix: "put `disable-model-invocation: true` back in its frontmatter: wizard has no caller, and tdd restates the AGENTS.md hard rule and docs/engineering/testing.md, so either description would cost every session for nothing",
  },
  {
    phrase: "docs/harness/claude-code.md",
    fix: "point it at `docs/agents/pstack.md`, which maps pstack's Cursor names and says which of this repository's rules win",
  },
  {
    phrase: "/setup-matt-pocock-skills",
    fix: 'point at the "Agent skills" section of CLAUDE.md and docs/agents/issue-tracker.md instead — this repository has no such command',
  },
  {
    phrase: "Compact the current conversation into a handoff document",
    fix: "set the description to: Write a handoff document for another agent to read later. To start one now: claude-handoff.",
  },
  {
    phrase:
      "Hand the current conversation off to a fresh background agent that picks up the work immediately.",
    fix: "set the description to: Launch a background agent now (`claude --bg`) seeded with a handoff summary. For a document to read later: handoff.",
  },
  {
    phrase: "Implement a piece of work based on a spec or set of tickets.",
    fix: "set the description to: Implement one spec or a few tickets yourself in this session. A whole ticket graph: implement-spec; a roadmap feature: new-feature.",
  },
  {
    phrase: "Implement the result of /to-spec and /to-tickets in code.",
    fix: "set the description to: Implement a spec's whole ticket graph on one integration branch, fanning out subagents only for independent tickets. One spec or ticket: implement.",
  },
  {
    phrase: "Writing, explore: mine raw fragments, no structure yet.",
    fix: "set the description to: Writing step 1 (explore): collect raw fragments in one file, no structure. Then writing-shape or writing-beats.",
  },
  {
    phrase: "Writing, exploit: shape raw material into an article, paragraph by paragraph.",
    fix: "set the description to: Writing step 2 (exploit), arguing each block: shape a fragments file into an article, paragraph by paragraph. Or writing-beats.",
  },
  {
    phrase: "Writing, exploit; assemble raw material into a journey of beats",
    fix: "set the description to: Writing step 2 (exploit), picking among next beats: walk a fragments file as a journey of beats, each term grounded first. Or writing-shape.",
  },
  {
    phrase: "Manages stacked PRs and splits multi-part work into reviewable branches",
    skills: ["gh-stack"],
    fix: 'set the description to: "Stacked PRs with the gh-stack CLI: create, view, edit, push, submit, sync, rebase, merge or check out a stack, or split work into reviewable branches."',
  },
  {
    phrase: "If no `GLOSSARY.md` exists, create one when the first term is resolved.",
    skills: ["domain-modeling"],
    fix: "say that the glossary is `docs/product/glossary/`, one file per domain, and that `pnpm check:repo glossary` refuses a GLOSSARY.md, GLOSSARY-MAP.md or CONTEXT.md",
  },
  {
    phrase: "or recording or editing an ADR.",
    fix: "set the description to: Build and sharpen a project's domain model. Use when discussing codebase terminology or writing or editing a GLOSSARY.md. Recording an ADR: adr.",
  },
  {
    phrase: "which points at `docs/agents/issue-tracker.md`",
    skills: ["implement-spec", "wayfinder"],
    fix: 'read `docs/agents/issue-tracker.md` and `docs/agents/triage-labels.md` and say that the CLAUDE.md "Agent skills" section points at the canonical skill index and provider contract, not at the tracker documents (#3302)',
  },
  {
    phrase: "should be run in the background where possible for maximum concurrency",
    skills: ["implement-spec"],
    fix: 'make subagents the exception: main loop by default, independent tickets only, at most three, or when the user asked (working-rules "Delegating"; #3302)',
  },
  {
    phrase: "calls the Skill tool with `tdd`",
    skills: ["implement-spec"],
    fix: "follow `.agents/skills/tdd/SKILL.md`, an owner-typed skill no session can load by itself, and run one focused test file per cycle (#3302)",
  },
  {
    phrase: "This allows for maximum concurrency.",
    skills: ["implement-spec"],
    fix: "keep new implementers inside the three-worker cap (#3302)",
  },
  {
    phrase: "Fix all issues raised by the review in a single **implementer subagent**",
    skills: ["implement-spec"],
    fix: "fix review findings yourself unless you delegated (#3302)",
  },
  {
    phrase: "Skill tool",
    skills: ["wayfinder", "tdd"],
    fix: "name the skill to load and leave the mechanism to the host; Claude Code uses the Skill tool (#3302)",
  },
  {
    phrase: "Fire the research subagents",
    skills: ["wayfinder"],
    fix: "run research tickets in this context unless the reading would bloat it, the tickets are independent, or the user asked for workers (#3302)",
  },
  {
    phrase: "Spin up a **background agent** to do the research",
    skills: ["research"],
    fix: 'research in this context by default; delegate only for a reason in working-rules "Delegating" (#3302)',
  },
  {
    phrase: "(the reviewer agents in `.claude/agents/`)",
    skills: ["tdd"],
    fix: "name the `verify` skill and the reviewer agents AGENTS.md requires (#3302)",
  },
  {
    phrase: "the full test suite once at the end",
    skills: ["implement"],
    fix: "one focused test file per change; CI runs the whole suite; a bare `pnpm test` is refused (#3302)",
  },
  {
    phrase: "Use /tdd",
    skills: ["implement"],
    fix: "point at `.agents/skills/tdd/SKILL.md`, not a slash command (#3302)",
  },
];

/** Each override a vendored skill has lost, given `{ [name]: SKILL.md contents }`. */
export function vendoredSkillProblems(contentsByName) {
  const problems = [];
  for (const [name, contents] of Object.entries(contentsByName))
    for (const { phrase, required, fix, skills } of VENDORED_SKILL_OVERRIDES) {
      if (skills && !skills.includes(name)) continue;
      if (phrase && contents.includes(phrase))
        problems.push(`.agents/skills/${name}/SKILL.md: names \`${phrase}\`; ${fix}`);
      if (required && !contents.includes(required))
        problems.push(`.agents/skills/${name}/SKILL.md: lacks \`${required}\`; ${fix}`);
    }
  return problems;
}

/**
 * A backticked token that names a repo path: it starts at one of the repo's top-level
 * directories. Globs and placeholders (`*`, `<feature>`, `…`, anything called `example`) are
 * prose, not a path; a bracketed Next.js segment such as `[shopSlug]` is literal, because the
 * directory is named exactly that.
 */
const DOC_PATH = /`((?:src|scripts|docs|e2e|config|infra|\.claude|\.agents|\.codex)\/[^`\s]*)`/g;

/**
 * A line that tells history or names a path by its absence rather than giving an instruction:
 * "(was …)", "until 2026-10-07", "used to", "was deleted", "exist nowhere". Its paths are left
 * alone, so a doc can still say where a file used to be (2026-10-13 re-review, item 18).
 */
const NOT_AN_INSTRUCTION =
  /\(was\b|\bwas `|\buntil 20\d\d-|\bused to\b|\bis gone\b|\bno longer\b|\b(?:was|were) (?:deleted|removed|renamed|moved)\b|\bbefore 20\d\d-|\bformerly\b|\bexists? nowhere\b/i;

/** A module specifier resolves with any of these, so `e2e/fixtures` names `e2e/fixtures.ts`. */
const MODULE_EXTENSIONS = ["", ".ts", ".tsx", ".mjs", ".js"];

/**
 * The backticked repo paths in one Markdown file that resolve to nothing. `exists` answers for a
 * repo-relative path. The caller drops gitignored outputs (`.claude/.hook-log`), which a doc may
 * name though no checkout of main contains them.
 */
export function missingDocPaths(contents, exists) {
  const missing = [];
  const seen = new Set();
  for (const line of String(contents).split("\n")) {
    if (NOT_AN_INSTRUCTION.test(line)) continue;
    for (const match of line.matchAll(DOC_PATH)) {
      const token = match[1].replace(/[.,;:]+$/, "").replace(/:\d+(?:-\d+)?$/, "");
      if (seen.has(token) || /[*<…]|example/.test(token)) continue;
      seen.add(token);
      const bare = token.replace(/\/$/, "");
      if (!MODULE_EXTENSIONS.some((ext) => exists(`${bare}${ext}`))) missing.push(token);
    }
  }
  return missing;
}

/**
 * A backticked file name with no repo-root prefix, such as `registry.ts` or `_lib/queue.ts`: a
 * feature README names its own files that way, relative to the module.
 */
const MODULE_FILE =
  /`((?!(?:src|scripts|docs|e2e|config|infra|\.claude|\.agents|\.codex)\/)[\w.[\]-]+(?:\/[\w.[\]-]+)*\.(?:ts|tsx|mjs|js|md|json|css|sql))`/g;

/**
 * A feature module's README is its map (issue #2755), so a file it names must exist like any
 * handoff doc's: repo paths through `missingDocPaths`, and bare file names against `moduleDir`.
 */
export function missingModulePaths(contents, moduleDir, exists) {
  const missing = missingDocPaths(contents, exists);
  const seen = new Set(missing);
  for (const line of String(contents).split("\n")) {
    if (NOT_AN_INSTRUCTION.test(line)) continue;
    for (const match of line.matchAll(MODULE_FILE)) {
      const token = match[1];
      if (seen.has(token) || /example/.test(token)) continue;
      seen.add(token);
      if (!exists(`${moduleDir}/${token}`)) missing.push(token);
    }
  }
  return missing;
}

/**
 * Which of `tokens` .gitignore covers, in one bounded `git check-ignore`. Asked by pattern
 * (`--no-index`), never by disk, so `e2e/screenshots/` counts in a fresh clone that has not made
 * it yet (CI) exactly as in a checkout that has. Exit 1 means none.
 */
export function gitignoredPaths(root, tokens) {
  const unique = [...new Set(tokens)];
  if (unique.length === 0) return new Set();
  const result = runBounded("git", ["check-ignore", "--no-index", "--stdin"], {
    cwd: root,
    encoding: "utf8",
    input: unique.join("\n"),
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  });
  return new Set(
    String(result.stdout ?? "")
      .split("\n")
      .filter(Boolean),
  );
}

/** Mirrors resolve to the canonical directory; copied bodies inevitably drift. */
export function providerSkillProblems(canonical, mirrors) {
  return canonical
    .filter((name) => mirrors[name] !== true)
    .map((name) => `.claude/skills/${name}: must resolve to .agents/skills/${name}`);
}

const RESTATED_AGENT_PIN =
  /\b(?:model|effort):\s*`?(?:sonnet|opus|haiku|low|medium|high|xhigh|max)\b|\bstrongest model\b/i;

export function restatedAgentPins(file, contents) {
  return contents
    .split("\n")
    .flatMap((line, index) =>
      RESTATED_AGENT_PIN.test(line)
        ? [
            `${file}:${index + 1}: names a reviewer's model or effort, which only the agent's frontmatter in .claude/agents/ pins; say "its frontmatter pins its model" instead`,
          ]
        : [],
    );
}

function routeRowNeeds(markdown) {
  return markdown
    .split("\n")
    .filter((line) => line.startsWith("| ") && !/^\|\s*-+/.test(line))
    .map((line) => line.split("|")[1].trim())
    .filter((need) => need && need !== "You need");
}

export function duplicatedRouteRows(agentsMd, routeMapMd) {
  const core = new Set(routeRowNeeds(agentsMd));
  return routeRowNeeds(routeMapMd)
    .filter((need) => core.has(need))
    .map(
      (need) =>
        `docs/agents/route-map.md: the row "${need}" is also in AGENTS.md's route map; keep it in one of the two`,
    );
}

const RUBRIC = "docs/agents/review-rubric.md";

export function reviewerWithoutDroppedList(agentName, contents, receiptAgents = []) {
  if (receiptAgents.includes(agentName)) {
    if (contents.includes(RUBRIC)) return [];
    return [
      `.claude/agents/${agentName}.md: a receipt reviewer reports in the shape of \`${RUBRIC}\`, which its receipt hook checks; cite it`,
    ];
  }
  if (["Explore", "poteto-agent"].includes(agentName) || /\*\*Dropped\*\*/.test(contents))
    return [];
  return [
    `.claude/agents/${agentName}.md: a reviewer ends its report with a **Dropped** list, the findings it considered and could not prove; add the paragraph the other reviewers carry`,
  ];
}

const hookScript = (text) => text.match(/scripts\/[\w.-]+\.mjs/)?.[0];

export function hookTableProblems(hooksDoc, hookCommands) {
  const described = new Set(
    hooksDoc
      .split("\n")
      .filter((line) => /^\| `[A-Z]\w+`/.test(line))
      .map((line) => `${line.match(/^\| `(\w+)`/)[1]} ${hookScript(line.split("|")[2] ?? "")}`),
  );
  const wired = new Set(
    hookCommands
      .filter(({ command }) => hookScript(command))
      .map(({ event, command }) => `${event} ${hookScript(command)}`),
  );
  return [
    ...[...wired]
      .filter((hook) => !described.has(hook))
      .map(
        (hook) =>
          `docs/agents/session-hooks.md: .claude/settings.json wires ${hook} and the events table has no row for it; add the row, or unwire the hook`,
      ),
    ...[...described]
      .filter((hook) => !wired.has(hook))
      .map(
        (hook) =>
          `.claude/settings.json: docs/agents/session-hooks.md describes ${hook}, which no hook runs; wire it, or delete the row and the script`,
      ),
  ];
}
