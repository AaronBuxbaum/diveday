// Keeps the agent layer in sync: skills on disk vs the skill index and AGENTS.md,
// and skill/agent frontmatter. Many short-lived parallel
// sessions rely on these being accurate; drift here silently misroutes every one of them.
import { existsSync } from "node:fs";
import { access, lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import {
  duplicatedRouteRows,
  gitignoredPaths,
  linkedSkillProblems,
  missingDocPaths,
  missingModulePaths,
  providerSkillProblems,
  restatedAgentPins,
  reviewerWithoutDroppedList,
  vendoredSkillProblems,
} from "./agent-layer.mjs";
import { listDirs } from "./check-context-budget.mjs";
import { findLaunchProblems } from "./mcp-launch-guard.mjs";
import { RECEIPT_AGENTS } from "./review-receipt.mjs";
import { ruleTableProblems } from "./rule-tables.mjs";
import { registryProblems, rulesRegistry } from "./rules-registry.mjs";

const ROOT = process.cwd();
const problems = [];

function frontmatter(contents, file) {
  const match = contents.match(/^---\n([\s\S]*?)\n---/);
  if (!match) {
    problems.push(`${file}: missing frontmatter block`);
    return {};
  }
  const fields = {};
  for (const line of match[1].split("\n")) {
    const separator = line.indexOf(":");
    if (separator > 0) fields[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return fields;
}

// 1. Every skill directory has a SKILL.md whose name matches and which describes its trigger.
// A skill vendored under `.agents/skills/` is linked in, and `listDirs` follows the link, so a
// linked skill's frontmatter is checked like a local one's.
// `pnpm-*` skills are installed from dependencies by `pnpm install` and gitignored
// (.agents/skills/.gitignore); they are not this repo's to name, lock or rename.
const skillDirs = (await listDirs(ROOT, ".claude/skills")).filter(
  (name) => !name.startsWith("pnpm-"),
);
const canonicalSkills = await listDirs(ROOT, ".agents/skills");
const mirrors = {};
for (const name of canonicalSkills) {
  const canonical = await realpath(path.join(ROOT, ".agents/skills", name));
  mirrors[name] = await realpath(path.join(ROOT, ".claude/skills", name))
    .then((p) => p === canonical)
    .catch(() => false);
}
problems.push(...providerSkillProblems(canonicalSkills, mirrors));
const linkedSkills = new Set();
for (const dir of skillDirs) {
  if ((await lstat(path.join(ROOT, ".claude/skills", dir))).isSymbolicLink()) linkedSkills.add(dir);
}
for (const dir of skillDirs) {
  const file = `.claude/skills/${dir}/SKILL.md`;
  let contents;
  try {
    contents = await readFile(path.join(ROOT, file), "utf8");
  } catch {
    problems.push(`${file}: missing — every skill directory needs a SKILL.md`);
    continue;
  }
  const fields = frontmatter(contents, file);
  if (fields.name && fields.name !== dir)
    problems.push(`${file}: frontmatter name "${fields.name}" does not match directory "${dir}"`);
  if (!fields.description)
    problems.push(
      `${file}: frontmatter needs a description — it is how sessions decide to load the skill`,
    );
}

// 2. The skill index and AGENTS.md reference exactly the local skills; a linked skill is
// indexed by `skills-lock.json` instead, which names its upstream source.
const skillIndex = await readFile(path.join(ROOT, ".claude/skills/README.md"), "utf8");
const agentsMd = await readFile(path.join(ROOT, "AGENTS.md"), "utf8");
const indexed = new Set([...skillIndex.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]));
const lockData =
  JSON.parse(await readFile(path.join(ROOT, "skills-lock.json"), "utf8")).skills ?? {};
for (const dir of skillDirs.filter((name) => lockData[name]?.sourceType === "local")) {
  if (!indexed.has(dir))
    problems.push(`.claude/skills/README.md: skill "${dir}" exists but is not in the index table`);
}
for (const name of indexed) {
  if (!skillDirs.includes(name))
    problems.push(
      `.claude/skills/README.md: index lists "${name}" but .claude/skills/${name}/ does not exist`,
    );
}
const locked = Object.keys(
  JSON.parse(await readFile(path.join(ROOT, "skills-lock.json"), "utf8")).skills ?? {},
);
problems.push(...linkedSkillProblems([...linkedSkills], locked));
const vendored = {};
for (const name of linkedSkills)
  vendored[name] = await readFile(
    path.join(ROOT, ".agents/skills", name, "SKILL.md"),
    "utf8",
  ).catch(() => "");
problems.push(...vendoredSkillProblems(vendored));

// 3. Reviewer agents: filename matches frontmatter, and the skill index mentions each.
const agentFiles = (await readdir(path.join(ROOT, ".claude/agents"))).filter((f) =>
  f.endsWith(".md"),
);
for (const file of agentFiles) {
  const agentName = file.replace(/\.md$/, "");
  const agentSource = await readFile(path.join(ROOT, ".claude/agents", file), "utf8");
  const fields = frontmatter(agentSource, `.claude/agents/${file}`);
  problems.push(...reviewerWithoutDroppedList(agentName, agentSource, Object.keys(RECEIPT_AGENTS)));
  if (fields.name && fields.name !== agentName)
    problems.push(
      `.claude/agents/${file}: frontmatter name "${fields.name}" does not match filename`,
    );
  if (!skillIndex.includes(agentName))
    problems.push(`.claude/skills/README.md: reviewer agent "${agentName}" is not mentioned`);
}
const agentPinReaders = [
  ".claude/skills/README.md",
  "AGENTS.md",
  "AGENTS.subagent.md",
  ...(await readdir(path.join(ROOT, "docs/agents")))
    .filter((file) => file.endsWith(".md"))
    .map((file) => `docs/agents/${file}`),
];
for (const file of agentPinReaders) {
  const contents = await readFile(path.join(ROOT, file), "utf8").catch(() => "");
  problems.push(...restatedAgentPins(file, contents));
}

// 5. AGENTS.md's route map is the primary navigation surface every session reads first — a
// renamed or deleted path there silently misroutes all future sessions. Extract every
// backtick-wrapped token that looks like a repo path (starts with src/, scripts/, docs/, e2e/, or
// .claude/) and assert it exists on disk. Skip glob-ish or placeholder tokens (`**`, `<feature>`)
// — those are prose, not a literal path — but treat bracketed dynamic segments like `[shopSlug]`
// literally, since Next.js directories are named exactly that.
const routePathPattern = /`((?:src|scripts|docs|e2e|config|infra|\.claude)\/[^`]*)`/g;
const repoPathTokens = (markdown) =>
  new Set(
    [...markdown.matchAll(routePathPattern)]
      .map((m) => m[1])
      .filter((token) => !token.includes("*") && !token.includes("<")),
  );
const routePathTokens = repoPathTokens(agentsMd);
problems.push(
  ...duplicatedRouteRows(
    agentsMd,
    await readFile(path.join(ROOT, "docs/agents/route-map.md"), "utf8").catch(() => ""),
  ),
);
for (const token of routePathTokens) {
  try {
    await access(path.join(ROOT, token));
  } catch {
    problems.push(`AGENTS.md: route-map path "${token}" does not exist`);
  }
}

// 5a. Reviewer agents run with `omitClaudeMd: true` and read `AGENTS.subagent.md` instead: the
// route map's review-relevant rows and the hard rules. It misroutes the same way AGENTS.md does
// when a path in it is renamed away, and an agent that skips CLAUDE.md without pointing at it
// reviews with no map at all.
const subagentMd = await readFile(path.join(ROOT, "AGENTS.subagent.md"), "utf8").catch(() => null);
if (subagentMd === null) {
  problems.push("AGENTS.subagent.md: missing — the reviewer agents read it in place of AGENTS.md");
} else {
  for (const token of repoPathTokens(subagentMd)) {
    try {
      await access(path.join(ROOT, token));
    } catch {
      problems.push(`AGENTS.subagent.md: path "${token}" does not exist`);
    }
  }
}
for (const file of agentFiles) {
  const contents = await readFile(path.join(ROOT, ".claude/agents", file), "utf8");
  const head = contents.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  if (/^omitClaudeMd:\s*true\s*$/m.test(head) && !contents.includes("AGENTS.subagent.md"))
    problems.push(
      `.claude/agents/${file}: omitClaudeMd is set but the body never points at AGENTS.subagent.md`,
    );
}

// 5b. The path-scoped rules carry the other half of the route map — the rows that only matter
// under one directory moved there so a session that never touches it never pays for them — and
// misroute exactly as badly when a path they name is renamed away. Every rules file needs
// frontmatter with a `paths:` list (a rule without one is loaded at launch, which the context
// budget counts, but is almost always a rule that meant to be scoped and forgot), and every
// backticked repo path in it must exist.
async function rulesFiles(relative = "") {
  const dir = path.join(ROOT, ".claude/rules", relative);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...(await rulesFiles(next)));
    else if (entry.name.endsWith(".md")) found.push(next);
  }
  return found.sort();
}
const ruleFiles = await rulesFiles();
let rulePathCount = 0;
for (const file of ruleFiles) {
  const relative = `.claude/rules/${file}`;
  const contents = await readFile(path.join(ROOT, relative), "utf8");
  const block = contents.match(/^---\n([\s\S]*?)\n---/);
  if (!block) {
    problems.push(
      `${relative}: no frontmatter — a rule needs \`paths:\` so it loads only beside the files it governs; without one it is loaded by every session`,
    );
  } else if (!/^paths:/m.test(block[1])) {
    problems.push(
      `${relative}: frontmatter has no \`paths:\` list, so every session loads it in full — scope it, or move it into AGENTS.md where the budget can see it`,
    );
  } else {
    const globs = [...block[1].matchAll(/^\s*-\s*"?([^"\n]+?)"?\s*$/gm)].map((m) => m[1]);
    if (globs.length === 0) problems.push(`${relative}: \`paths:\` names no patterns`);
    for (const glob of globs) {
      // The literal directory prefix of each glob must exist: `src/db/**` needs `src/db`,
      // `scripts/aws-*.mjs` needs `scripts`.
      const beforeGlob = glob.split(/[*{[]/)[0];
      const literal = beforeGlob.includes("/")
        ? beforeGlob.slice(0, beforeGlob.lastIndexOf("/"))
        : beforeGlob;
      if (!literal) continue;
      try {
        await access(path.join(ROOT, literal));
      } catch {
        problems.push(`${relative}: \`paths:\` pattern "${glob}" — ${literal} does not exist`);
      }
    }
  }
  for (const token of repoPathTokens(contents)) {
    rulePathCount += 1;
    try {
      await access(path.join(ROOT, token));
    } catch {
      problems.push(`${relative}: path "${token}" does not exist`);
    }
  }
}

// 5c. The handoff docs a session acts on: `docs/agents/*.md`, this repo's own skills and the
// reviewer agents. Until 2026-10-13 nothing read their paths, and ten live instructions pointed
// at files the splits had moved (`src/db/schema.ts`, `MarketingNav.tsx`, `src/db/*-templates.ts`).
// A linked skill is vendored from elsewhere and left alone; a line telling history ("(was …)",
// "until 2026-…") is exempt in `missingDocPaths`; a gitignored output is a real thing to name.
const handoffDocs = [
  ...(await readdir(path.join(ROOT, "docs/agents")))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/agents/${name}`),
  ...skillDirs
    .map((dir) => `.agents/skills/${dir}/SKILL.md`)
    .filter((file) => existsSync(path.join(ROOT, file))),
  ...agentFiles.map((file) => `.claude/agents/${file}`),
].sort();
const missingHandoff = [];
for (const file of handoffDocs) {
  const contents = await readFile(path.join(ROOT, file), "utf8");
  for (const token of missingDocPaths(contents, (relative) =>
    existsSync(path.join(ROOT, relative)),
  ))
    missingHandoff.push({ file, token });
}
const ignoredHandoff = gitignoredPaths(
  ROOT,
  missingHandoff.map((item) => item.token),
);
for (const { file, token } of missingHandoff) {
  if (!ignoredHandoff.has(token)) problems.push(`${file}: path "${token}" does not exist`);
}

// 5d. A feature area's README, and a concept folder's, is that folder's map (issue #2755): it
// names its own files bare (`registry.ts`), relative to the folder, and anything else by repo
// path. A renamed file misroutes the next session exactly as a stale handoff doc does.
let featureReadmeCount = 0;
const featureFolders = [];
for (const area of await listDirs(ROOT, "src/features")) {
  featureFolders.push(`src/features/${area}`);
  for (const concept of await listDirs(ROOT, `src/features/${area}`))
    featureFolders.push(`src/features/${area}/${concept}`);
}
for (const moduleDir of featureFolders) {
  const readme = `${moduleDir}/README.md`;
  if (!existsSync(path.join(ROOT, readme))) continue;
  featureReadmeCount += 1;
  const contents = await readFile(path.join(ROOT, readme), "utf8");
  for (const token of missingModulePaths(contents, moduleDir, (relative) =>
    existsSync(path.join(ROOT, relative)),
  ))
    problems.push(`${readme}: path "${token}" does not exist`);
}

// 6. The permission allowlist references real things. A dead entry is worse
// than a missing one: it advertises a tool that doesn't exist (sessions go
// looking for scripts/screenshot.mjs) or silently grants nothing (a pnpm
// script that was renamed away prompts on every use instead of never).
const settings = JSON.parse(await readFile(path.join(ROOT, ".claude/settings.json"), "utf8"));
const pnpmBuiltins = new Set(["install", "add", "remove", "run", "exec", "dlx", "why", "outdated"]);
const packageScripts = new Set(
  Object.keys(JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8")).scripts ?? {}),
);
for (const entry of settings.permissions?.allow ?? []) {
  const bash = entry.match(/^Bash\((.+)\)$/)?.[1];
  if (!bash) continue;
  const scriptFile = bash.match(/^node (scripts\/[\w./-]+?)(?::\*)?$/)?.[1];
  if (scriptFile) {
    try {
      await access(path.join(ROOT, scriptFile));
    } catch {
      problems.push(`.claude/settings.json: allow entry "${entry}" — ${scriptFile} does not exist`);
    }
  }
  const pnpmTarget = bash.match(/^pnpm ([\w:.-]+?)(?::\*)?(?: .*)?$/)?.[1];
  if (pnpmTarget && !pnpmBuiltins.has(pnpmTarget) && !packageScripts.has(pnpmTarget)) {
    problems.push(
      `.claude/settings.json: allow entry "${entry}" — package.json has no "${pnpmTarget}" script`,
    );
  }
}

// 6b. Every hook command names a script that exists. A hook whose script is gone does not
// fail loudly: Claude Code reports a non-blocking "hook error" once and carries on, and the
// rule the hook enforced is silently back to being remembered. The same goes for a script
// that exists but is never wired — it looks like enforcement in the tree and enforces nothing.
const hookCommands = Object.entries(settings.hooks ?? {}).flatMap(([event, entries]) =>
  entries.flatMap((entry) =>
    (entry.hooks ?? []).map((hook) => ({ event, command: hook.command ?? "" })),
  ),
);
const wiredScripts = new Set();
for (const { event, command } of hookCommands) {
  const script = command.match(/scripts\/([\w.-]+\.mjs)/)?.[1];
  if (!script) {
    problems.push(`.claude/settings.json: ${event} hook "${command}" does not run a scripts/ file`);
    continue;
  }
  wiredScripts.add(script);
  if (!existsSync(path.join(ROOT, "scripts", script))) {
    problems.push(
      `.claude/settings.json: ${event} hook runs scripts/${script}, which does not exist`,
    );
  }
}
for (const script of [
  "guard-bash.mjs",
  "guard-read.mjs",
  "format-touched.mjs",
  "session-context.mjs",
  "explain-failure.mjs",
  "stray-processes.mjs",
  "unfinished-promises.mjs",
  "unpushed-work.mjs",
]) {
  if (!wiredScripts.has(script)) {
    problems.push(
      `scripts/${script} is a session hook but .claude/settings.json does not wire it — it enforces nothing until it runs`,
    );
  }
}

// 7. Every guard on disk actually runs. A scripts/check-*.mjs that check-repo.mjs
// doesn't spawn is a ratchet nobody turns — it would pass review as "checked"
// while never executing in `pnpm check`.
const checkRepoSource = await readFile(path.join(ROOT, "scripts/rules-registry.mjs"), "utf8");
// A guard that reads the network instead of the tree runs on a schedule, never per branch:
// `check-follow-ups.mjs` reads the live tracker, and inside check:repo one malformed issue
// turned every open pull request red (#2036). It still has to run somewhere, so its
// workflow must name it.
// `check-pr-body.mjs` and `check-referee-edits.mjs` are the other kind of elsewhere: they read a
// pull request's body, which no branch contains, so CI's safeguards job hands them the body.
const SCHEDULED_GUARDS = {
  "check-follow-ups.mjs": [".github/workflows/follow-ups.yml", "pnpm check:follow-ups"],
  "check-pr-body.mjs": [".github/workflows/ci.yml", "node scripts/check-pr-body.mjs"],
  "check-referee-edits.mjs": [".github/workflows/ci.yml", "node scripts/check-referee-edits.mjs"],
};
for (const [file, [workflow, command]] of Object.entries(SCHEDULED_GUARDS)) {
  const source = await readFile(path.join(ROOT, workflow), "utf8").catch(() => "");
  if (!source.includes(command))
    problems.push(`${workflow}: must run \`${command}\` — ${file} runs nowhere else`);
  if (checkRepoSource.includes(`"${file}"`))
    problems.push(
      `scripts/check-repo.mjs: ${file} reads what no branch contains and runs in ${workflow}, not per branch`,
    );
}
const checkScripts = (await readdir(path.join(ROOT, "scripts"))).filter(
  (file) =>
    file.startsWith("check-") &&
    file.endsWith(".mjs") &&
    !file.endsWith(".test.mjs") &&
    file !== "check-repo.mjs" &&
    // Opt-in / env-shaped checks that check-repo runs are listed in its own
    // `GUARDS` table (scripts/rules-registry.mjs). Two standing exceptions: the e2e build probe, which needs
    // a completed `pnpm e2e:build` to have anything to inspect, and check-all,
    // which is the orchestrator one level *above* check-repo — it spawns this
    // file, so requiring this file to spawn it would be a cycle.
    file !== "check-e2e-build.mjs" &&
    file !== "check-all.mjs" &&
    !(file in SCHEDULED_GUARDS),
);
// The rules registry (scripts/rules-registry.mjs) is the one index of the written rules: every
// guard and every rule test has a holder that exists, opens with the sentence it holds, and cites
// only decisions that exist. No document states a count; the index is the count.
problems.push(...registryProblems(await rulesRegistry(ROOT), ROOT));

for (const file of checkScripts) {
  if (!checkRepoSource.includes(`"${file}"`))
    problems.push(
      `scripts/check-repo.mjs: ${file} exists but is never spawned — add it to GUARDS in scripts/rules-registry.mjs or it will never run`,
    );
}

// 8. Nothing agent-facing is launched through a package manager in a way that
// corrupts the stream a client reads. The rule and its reasoning live in
// scripts/mcp-launch-guard.mjs, which the test imports; this is the call that
// points it at the real tree.
const [mcpConfig, launchConfig] = await Promise.all(
  [".mcp.json", ".claude/launch.json"].map(async (file) => {
    try {
      return JSON.parse(await readFile(path.join(ROOT, file), "utf8"));
    } catch {
      problems.push(`${file}: missing or not valid JSON`);
      return undefined;
    }
  }),
);
problems.push(
  ...findLaunchProblems({
    mcp: mcpConfig,
    launch: launchConfig,
    exists: (command) => existsSync(path.resolve(ROOT, command)),
  }),
);

const ruleTables = ruleTableProblems(ROOT);
problems.push(...ruleTables.problems);

if (problems.length > 0) {
  console.error(`Agent-layer drift:\n${problems.map((item) => `- ${item}`).join("\n")}`);
  console.error(
    "Fix the stale reference (or add the missing index entry) in the same change — parallel sessions navigate by these files.",
  );
  process.exit(1);
}

console.log(
  `agents: ${skillDirs.length} skills (${linkedSkills.size} linked in from .agents/skills), ${agentFiles.length} reviewer agents, ${ruleFiles.length} path-scoped rules, ${hookCommands.length} hooks, ${routePathTokens.size} AGENTS.md and ${rulePathCount} rules paths in sync, ${handoffDocs.length} handoff docs' and ${featureReadmeCount} feature READMEs' paths resolve; ${ruleTables.proseOnly} of ${ruleTables.total} hand-written rules name no machine holder`,
);
