#!/usr/bin/env node
// A `PreToolUse` hook on `Bash` that refuses the command shapes this repository has
// already been burned by, and names the correct form in the refusal.
//
// All three are written down as hard rules in AGENTS.md, and being written down is not
// what stopped them. Each was followed for a while and then wasn't — a rule in prose is
// only as reliable as the odds that the session reading thirteen thousand words of it
// happens to be holding this particular sentence when it types the command. These three
// are mechanical, so they can be checked mechanically, and once they are the prose can
// stop being load-bearing.
//
//  1. `pnpm <script> -- <args>`. Unlike npm, pnpm *forwards* that `--` into the underlying
//     command instead of consuming it, so vitest/playwright see their own `--` and drop
//     everything after it. Nothing errors: the flags are silently ignored and the full
//     suite runs. CI's unit shards carry a five-line comment about the run where every
//     shard quietly ran the whole suite instead of its quarter.
//
//  2. Bare `git stash` / `git stash pop`. The stash stack is shared across every worktree
//     and every session on this machine, and `pop` takes whatever is on top — which may
//     be another session's uncommitted work. AGENTS.md's Parallel-work section asks for
//     `git stash push -u -m "<tag>"` and `git stash apply <sha>` instead, or better, a WIP
//     commit.
//
//  3. A long-running command piped into `tail` or `head`. Neither can flush, so if the
//     command outlives its tool timeout and is moved to the background, its output file
//     stays *empty* rather than filling in as it runs. That is the first link in the
//     nine-hour wait-loop of 2026-08-15: a `pnpm test` piped through `tail`, backgrounded,
//     watched for a marker that could never arrive.
//
//  4. The whole suite, locally. A bare `pnpm test`, `pnpm e2e`, `pnpm check` or `pnpm visual`
//     with no file, spec or filter runs work that belongs to CI's sharded runners
//     (docs/agents/verifying.md: measured 2026-08-28, twenty minutes local without finishing
//     against a few on CI, and a saturated box starves everything else on it). The focused
//     forms and `pnpm verify --push` are what a session runs. `DIVEDAY_ALLOW_WHOLE_SUITE=1`
//     in front of the command is the escape hatch, for the rare run that is the point.
//
//  5. A generated artifact read through the shell — `cat pnpm-lock.yaml`, `head .next/...`,
//     a Drizzle `snapshot.json`. The Read tool's own guard (`guard-read.mjs`) refuses these;
//     this is the same rule at the other door, so the shell is not the way around it.
//
//  6. A wholesale discard on a dirty tree — `git reset --hard`, `git checkout .`,
//     `git restore .`, `git clean -f`. AGENTS.md's Parallel-work section assumes another
//     session's uncommitted work may be sitting in this checkout, and these are the commands
//     that would throw it away without a trace. On a clean tree they discard nothing and pass;
//     on a dirty one the refusal lists what would be lost. `git push --force` without
//     `--force-with-lease`, and any push to `main`, are refused unconditionally: one
//     overwrites a branch somebody else may have advanced, the other skips the pull request.
//
//  7. Cancelling a `push` run on `main` — `gh run cancel <id>`, or a POST to
//     `actions/runs/<id>/cancel` (or `force-cancel`) through `gh api`. A main push run is
//     what publishes that commit's visual snapshot, the baseline every branch cut from it
//     compares against, which is why `ci.yml` gives each one a concurrency lane of its own.
//     Five main runs cancelled on 2026-10-12 and -13 each carry "The run was canceled by
//     @AaronBuxbaum", the identity every session's `gh` uses: explicit cancels, not
//     concurrency (code review 2026-10-13). The run's event and branch are read with one
//     `gh api` call; a run that cannot be read is let through, as every hook here fails open.
//
//  8. An environment file read through the shell — `grep -r . .env.local`, `cat .env`. The
//     settings deny the Read tool those names, and `grep`/`find` are allowed without a
//     prompt, so the shell printed production keys (2026-10-13 review, row 26). A reader
//     handed a `.env*` path other than `.env.example` is refused; `config/env-registry.mjs`
//     says what every key is, and `pnpm check:repo env` which ones are blank.
//
// The contract is Claude Code's: JSON on stdin, exit 2 with the reason on stderr to block,
// exit 0 to stay out of the way. It **fails open** on anything it does not understand —
// unparseable payload, unexpected shape, its own bug — because a guard that blocks the
// session because it broke is worse than the thing it prevents.

import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { recordRefusal } from "./hook-log.mjs";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The escape hatch for rule 4, written in front of the command like any other variable. */
export const WHOLE_SUITE_OVERRIDE = "DIVEDAY_ALLOW_WHOLE_SUITE=1";

/** Package scripts that run a whole suite when handed nothing to focus on. */
const WHOLE_SUITE_SCRIPTS = new Set(["test", "e2e", "e2e:run", "check", "visual"]);

/** Flags that narrow a run to something a session can wait for. */
const FOCUS_FLAGS =
  /^(?:--changed|--shard|-t|--testNamePattern|-g|--grep|--project|--last-failed)(?:=|$)/;

const flagsOnly = (args) => args.every((token) => token.startsWith("-"));

export const LONGEST_PLAIN_SLEEP_SECONDS = 30;

function sleepSeconds(segment) {
  const match = segment.match(/^(?:do\s+|then\s+)?sleep\s+(\d+(?:\.\d+)?)([smhd]?)$/);
  if (!match) return null;
  const unit = { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[match[2]];
  return Number(match[1]) * unit;
}

const PLAYBOOK_FORMS = [
  {
    refuses: (tokens) => tokens[0] === "curl" && tokens.some((t) => /api\.github\.com/.test(t)),
    form:
      "watches GitHub through `curl`, where an empty or rate-limited answer reads as green. Read checks with " +
      "`pnpm gates`, or `gh api repos/{owner}/{repo}/commits/<sha>/check-runs` for one commit.",
  },
  {
    refuses: (tokens) =>
      (tokens.includes("vitest") && tokens.includes("related")) ||
      (tokens[0] === "pnpm" && tokens.includes("--related")),
    form:
      "runs every test that imports the file, which for a schema or a shared module is the whole suite. " +
      "Run the test you are iterating on by path: `pnpm test <file>`; the verify skill names the schema guards to run after a schema edit.",
  },
  {
    refuses: (tokens) =>
      tokens[0] === "gh" &&
      ["pr", "issue"].includes(tokens[1]) &&
      ["view", "list", "checks", "status"].includes(tokens[2]),
    form:
      "goes through GitHub's GraphQL API, which cloud sessions are refused. Read through REST: " +
      '`gh api repos/{owner}/{repo}/pulls/<n>` (or `issues/<n>`), `gh api "repos/{owner}/{repo}/pulls?state=open"`, or ' +
      "`gh api repos/{owner}/{repo}/commits/<sha>/check-runs` (or `pnpm gates`).",
  },
  {
    refuses: (tokens) =>
      tokens[0] === "gh" &&
      tokens[1] === "pr" &&
      tokens[2] === "edit" &&
      tokens.some((t) => /^(?:--base|-B)(?:=|$)/.test(t)),
    form:
      "moves a pull request's base, which GitHub refuses on a stacked layer. Bring layers forward with " +
      "`gh stack rebase` then `gh stack push`; adopt an existing pull request with `gh stack link` (the stacked-prs skill).",
  },
  {
    refuses: (tokens) =>
      tokens[0] === "gh" &&
      tokens[1] === "pr" &&
      tokens[2] === "close" &&
      tokens.some((t) => t === "--delete-branch" || t === "-d"),
    form:
      "deletes the branch the layer above is based on, which closes that layer too and leaves a stray stack record. " +
      "Close it without `--delete-branch`; `node scripts/branch-gc.mjs` collects merged branches.",
  },
  {
    refuses: (tokens) =>
      tokens[0] === "gh" &&
      tokens[1] === "stack" &&
      ((tokens[2] === "view" && !tokens.some((t) => t === "--json" || t === "--short")) ||
        (tokens[2] === "submit" && !tokens.includes("--auto")) ||
        (["init", "add", "checkout"].includes(tokens[2]) && flagsOnly(tokens.slice(3))) ||
        ["switch", "modify"].includes(tokens[2])),
    form:
      "opens a prompt or a full-screen TUI under a terminal and waits forever. Run it non-interactively: " +
      '`gh stack view --json`, `gh stack submit --auto </dev/null`, `gh stack add -Am "<message>" <branch> </dev/null`, ' +
      "`gh stack init <branch>`, `gh stack checkout <target>`, `gh stack up`/`down` (the gh-stack skill's table).",
  },
  {
    refuses: (tokens) =>
      tokens[0] === "pnpm" &&
      (tokens[1] === "db:generate" || (tokens[1] === "run" && tokens[2] === "db:generate")) &&
      !tokens.some((t) => /^--name(?:=|$)/.test(t)),
    form:
      "makes drizzle-kit prompt for a migration name, which waits forever in a session. Name it: " +
      "`pnpm db:generate --name=<kebab-slug>` (the schema-change skill).",
  },
  {
    refuses: (tokens) =>
      tokens[0] === "claude" &&
      tokens.includes("--bg") &&
      !tokens.some((t) => /^(?:-n|--name)(?:=|$)/.test(t)),
    form:
      "launches a background agent nobody can find again in `claude agents`. Name it: " +
      '`claude --bg --name "<what it is doing>" "<handoff summary>"` (the claude-handoff skill).',
  },
  {
    refuses: (tokens) => (sleepSeconds(tokens.join(" ")) ?? 0) > LONGEST_PLAIN_SLEEP_SECONDS,
    form:
      `sleeps longer than ${LONGEST_PLAIN_SLEEP_SECONDS} seconds, which blocks the session and outlives tool timeouts. ` +
      "Wait for the thing itself with a bounded poll (`timeout 300 sh -c 'until <check>; do sleep 5; done'`), or end the turn with a wake-up.",
  },
];

function playbookViolation(segment) {
  const tokens = withoutEnvAssignments(segment.split(/\s+/));
  const rule = PLAYBOOK_FORMS.find(({ refuses }) => refuses(tokens));
  return rule ? `\`${segment}\` ${rule.form}` : null;
}

const POLL_LOOP = /(?:^|[\s;&|(])(?:until|while)\s[\s\S]*?\bdo\b[\s\S]*?\bsleep\b/;
const LOOP_BOUND = /\$\(\(|\(\(|\s-(?:lt|le|gt|ge)\s|\bseq\b|\{\d+\.\.\d+\}/;

export function unboundedWait(liveCommand) {
  return POLL_LOOP.test(liveCommand) && !LOOP_BOUND.test(liveCommand);
}

/** Generated artifacts nobody reads whole; the shell's half of `guard-read.mjs`. */
const GENERATED_ARTIFACT =
  /(?:^|[\s/])(?:pnpm-lock\.yaml|\.next\/|playwright-report\/|test-results\/|drizzle\/[^\s]*\/(?:snapshot|_journal)\.json)/;

/** Commands whose only purpose is to print a file. */
const PRINTERS = /^(?:cat|head|tail|less|more|bat)\b/;

/** Commands that print, search or copy out a file's contents. */
const READERS =
  /^(?:cat|head|tail|less|more|bat|tac|nl|grep|egrep|fgrep|rg|ag|awk|gawk|sed|cut|sort|uniq|strings|xxd|od|hexdump|base64|diff|cmp|jq|dd|source|\.)$/;

/** A `.env` file, or `.env.<anything>` except the generated, value-free `.env.example`. */
const ENV_FILE = /(?:^|\/)\.env(?:\.(?!example$)[\w.-]+)?$/;

/** A glob or brace expansion that the shell may expand to a `.env` file: `.env*`, `.env.{local,vercel}`. */
const ENV_PATTERN = /(?:^|\/)\.env[^/]*[*?{]/;

/**
 * Whether one argument names an environment file. Quotes are the shell's, not
 * the file's, so they are stripped; an input redirection (`<.env`) and a
 * `name=value` operand (`dd if=.env`) are read for their path.
 */
function namesEnvFile(token) {
  const bare = token.replaceAll(/['"]/g, "").replace(/^\d?</, "");
  const path = bare.includes("=") ? bare.slice(bare.lastIndexOf("=") + 1) : bare;
  return ENV_FILE.test(path) || ENV_PATTERN.test(path);
}

/**
 * The reader in `command` handed an environment file, or null. Judged on the
 * raw text rather than the quote-blanked form the other rules use, because a
 * quoted path (`cat ".env.local"`) is still a path. Heredoc bodies are dropped
 * and output redirections stripped first, so `cat >> .env.local <<'EOF'`, which
 * writes the file, is not a read.
 */
function envFileRead(command) {
  const withoutHeredocs = command.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?^\s*\2\s*$/gm, "");
  for (const segment of segments(withoutHeredocs)) {
    for (const part of withoutRedirection(segment).split("|")) {
      const tokens = withoutEnvAssignments(part.trim().split(/\s+/));
      if (READERS.test(tokens[0] ?? "") && tokens.slice(1).some(namesEnvFile)) {
        return tokens.join(" ");
      }
    }
  }
  return null;
}

function workingTreeChanges() {
  const status = readBounded("git", ["status", "--porcelain"], {
    cwd: ROOT,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  });
  return status.split("\n").filter(Boolean);
}

/** `{ event, branch }` of an Actions run, or null when `gh` cannot say. */
function actionsRun(repoPath, id) {
  try {
    const out = readBounded(
      "gh",
      ["api", `${repoPath}/actions/runs/${id}`, "--jq", '.event + " " + .head_branch'],
      {
        cwd: ROOT,
        encoding: "utf8",
        timeoutMs: SUBPROCESS_TIMEOUTS.ghHookRead,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const [event, branch] = String(out).trim().split(" ");
    return event && branch ? { event, branch } : null;
  } catch {
    return null;
  }
}

/**
 * The run a segment cancels, as `{ repoPath, id }`: `gh run cancel <id> [--repo o/r]`, or
 * `gh api [-X POST] repos/o/r/actions/runs/<id>/cancel` (and `force-cancel`). Null otherwise.
 */
export function cancelledRun(segment) {
  const cancel = segment.match(/^(?:do\s+)?gh\s+run\s+cancel\b(.*)$/);
  if (cancel) {
    const id = cancel[1].match(/(?:^|\s)(\d+)(?=\s|$)/)?.[1];
    if (!id) return null;
    const repo = cancel[1].match(/(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/)?.[1];
    return { repoPath: repo ? `repos/${repo}` : "repos/{owner}/{repo}", id };
  }
  if (/^gh\s+api\b/.test(segment)) {
    const endpoint = segment.match(
      /\/?(repos\/[^/\s'"]+\/[^/\s'"]+)\/actions\/runs\/(\d+)\/(?:force-)?cancel\b/,
    );
    if (endpoint) return { repoPath: endpoint[1], id: endpoint[2] };
  }
  return null;
}

/**
 * A cancel whose run id the shell fills in (`$id`, `$(...)`, backticks, `{}`) or that `xargs`
 * feeds: the guard cannot read the run's branch, so a bulk cancel of main runs passed unseen
 * (six within three seconds on 2026-11-01, all "canceled by @AaronBuxbaum", issue #3653).
 */
export function unreadableCancel(segment) {
  const viaXargs = /\bxargs\b.*\bgh\s+run\s+cancel\b/.test(segment);
  const gh = segment.match(/(?:^|\s)gh\s+run\s+cancel\b(.*)$/);
  const api = /(?:^|\s)gh\s+api\b.*\/actions\/runs\/[^/\s]*[$`{][^/\s]*\/(?:force-)?cancel\b/.test(
    segment,
  );
  return viaXargs || api || Boolean(gh && /[$`]|\{\}/.test(gh[1]));
}

function cancelViolation(segment, runOf) {
  if (unreadableCancel(segment)) {
    return (
      `\`${segment}\` cancels runs the guard cannot read which run it is, and a push to main must never be ` +
      "cancelled (it publishes that commit's visual snapshot, the baseline every branch compares against). " +
      "Cancel one run at a time with a literal run id of your own pull request's run: `gh run cancel <id>`."
    );
  }
  const target = cancelledRun(segment);
  if (!target) return null;
  const run = runOf(target.repoPath, target.id);
  if (run?.event !== "push" || run.branch !== "main") return null;
  return (
    `\`${segment}\` cancels run ${target.id}, a push to main. A main push run publishes that commit's ` +
    "visual snapshot, the baseline every branch cut from it compares against, so ci.yml gives each one a " +
    "lane of its own and never cancels it. Two overlapping main runs only queue behind the 20-job cap; " +
    "they do not cancel each other. Let it finish. To stop your own pull request's run, cancel that one."
  );
}

/** Commands whose output an agent has to wait minutes for. */
const LONG_RUNNING = [
  /\bpnpm\s+(test|check|build|dev|e2e|visual)\b/,
  /\bpnpm\s+(e2e|visual|test|check):[\w-]+/,
  /\b(vitest|playwright|next)\s+(run|test|build|dev)\b/,
  /\bpnpm\s+exec\s+(vitest|playwright|tsc)\b/,
];

/**
 * A `--` on its own, outside quotes. Written as a scan rather than a regex over the whole
 * string so an argument that legitimately *contains* `--` (a `--flag`, a `-- ` inside a
 * commit message) cannot be mistaken for the separator token.
 */
function hasBareDoubleDash(segment) {
  return segment
    .split(/\s+/)
    .slice(1)
    .some((token) => token === "--");
}

/**
 * The command with every heredoc body and quoted region blanked out, so a pattern is only
 * ever matched against text the shell would run.
 *
 * This is not a refinement, it is the difference between a guard and a nuisance. Writing
 * this file found out the hard way: a `python3 - <<'PY'` whose heredoc *documents* the
 * refused shape, and a `node -e '...'` whose script mentions it in a string, were both
 * refused as if they were pipelines. A guard that blocks the sentence describing the rule
 * is a guard people learn to route around, and a routed-around guard protects nothing.
 *
 * The cost is a shell-in-a-string (`sh -c "pnpm test | tail"`) going unrefused. That trade
 * is deliberate and one way round only: a false negative costs one uncaught command, a
 * false positive costs the guard its credibility.
 */
function withoutInertText(command) {
  const blank = (match) => " ".repeat(match.length);
  return (
    command
      // Heredocs first — a heredoc body can itself contain quotes that would otherwise
      // unbalance the quote scan below.
      .replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?^\s*\2\s*$/gm, blank)
      .replace(/'[^']*'|"[^"]*"/g, blank)
  );
}

function packageScripts(root = ROOT) {
  try {
    return new Set(
      Object.keys(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts ?? {}),
    );
  } catch {
    return new Set();
  }
}

/**
 * The left-hand side of a pipe, with any redirection it already carried stripped, so the
 * suggested replacement is something a reader can paste rather than a command wearing a
 * stray `2>&1` in front of the `>` this guard is about to add.
 */
function withoutRedirection(command) {
  return command
    .replace(/\s*\d?>&\d/g, "")
    .replace(/\s*\d?>>?\s*\S+/g, "")
    .trim();
}

/** Split on `;`, `&&`, `||`, and newlines so each simple command is judged on its own. */
function segments(command) {
  return command
    .split(/\n|;|&&|\|\|/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** The tokens after a leading run of `NAME=value` assignments. */
function withoutEnvAssignments(tokens) {
  let index = 0;
  while (index < tokens.length && /^[A-Z_][A-Z0-9_]*=/.test(tokens[index])) index += 1;
  return tokens.slice(index);
}

/**
 * Whether a whole-suite script was handed nothing to focus on: no positional argument and no
 * flag that narrows the run. `--reporter=dot` narrows nothing.
 */
function isUnfocused(args) {
  return !args.some((token) => !token.startsWith("-") || FOCUS_FLAGS.test(token));
}

/**
 * Rule 4's refusal for one segment, or null. Split out because it looks at three different
 * command shapes — a package script, `pnpm exec vitest run`, `pnpm exec playwright test` —
 * that share one reason.
 */
function wholeSuiteViolation(segment, scripts) {
  const tokens = withoutRedirection(segment).split(/\s+/);
  if (tokens.includes(WHOLE_SUITE_OVERRIDE)) return null;
  const command = withoutEnvAssignments(tokens);
  if (command[0] !== "pnpm") return null;

  /** @type {string | null} */
  let script = null;
  let args = [];
  if (command[1] === "exec" && command[2] === "vitest" && command[3] === "run") {
    script = "test";
    args = command.slice(4);
  } else if (command[1] === "exec" && command[2] === "playwright" && command[3] === "test") {
    script = "e2e";
    args = command.slice(4);
  } else {
    const name = command[1] === "run" ? command[2] : command[1];
    if (!WHOLE_SUITE_SCRIPTS.has(name) || !scripts.has(name)) return null;
    script = name;
    args = command.slice(command[1] === "run" ? 3 : 2);
  }
  if (!isUnfocused(args)) return null;

  const focused = {
    test: "`pnpm test <file> --reporter=dot` for the test you are iterating on; CI runs the whole suite",
    e2e: "`pnpm e2e <spec> --reporter=line` (or `pnpm e2e:run <spec>` after one `pnpm e2e:build`)",
    "e2e:run": "`pnpm e2e:run <spec> --reporter=line`",
    check:
      "`pnpm check:repo`, `pnpm lint`, `pnpm typecheck`, or all of it with `pnpm verify --push` — the local halves of the gate",
    visual: "a filtered visual-spec run (see the verify skill), or push and read CI's report",
  }[script];
  return (
    `\`${segment}\` runs the whole suite on this box. That work belongs to CI, which shards it across ` +
    `dedicated runners while a local run saturates the machine for twenty minutes and starves everything ` +
    `else on it (docs/agents/verifying.md). Run ${focused}. If the whole run is genuinely the point, ` +
    `say so in front of the command: \`${WHOLE_SUITE_OVERRIDE} ${segment}\`.`
  );
}

/**
 * Rule 6's refusal for one segment, or null. `changes` is the working tree's `git status
 * --porcelain` lines, computed lazily and only for a command that would discard them.
 */
function discardViolation(segment, changes) {
  const tokens = withoutEnvAssignments(segment.split(/\s+/));
  if (tokens[0] !== "git") return null;
  const [, subcommand, ...rest] = tokens;

  if (subcommand === "push") {
    const force = rest.some((token) => token === "--force" || token === "-f");
    if (force && !rest.some((token) => token.startsWith("--force-with-lease"))) {
      return (
        `\`${segment}\` — \`--force\` overwrites whatever the branch holds now, including a commit another session or ` +
        `a reviewer pushed since you last fetched. Use \`--force-with-lease\`, which refuses exactly that case.`
      );
    }
    const toMain = rest.some(
      (token) => token === "main" || token.endsWith(":main") || token === "refs/heads/main",
    );
    if (toMain) {
      return (
        `\`${segment}\` pushes to \`main\`. Nothing lands on \`main\` except through a pull request ` +
        `(AGENTS.md, Parallel work) — push your branch with \`git push -u origin <branch>\` and open one.`
      );
    }
    return null;
  }

  const wholesale =
    (subcommand === "reset" && rest.includes("--hard")) ||
    // `git checkout .` and `git checkout -- .` (never `git checkout <branch>`).
    (subcommand === "checkout" && rest.length > 0 && rest[rest.length - 1] === ".") ||
    (subcommand === "restore" && rest.some((token) => token === "." || token === ":/")) ||
    (subcommand === "clean" &&
      rest.some((token) => /^-[a-zA-Z]*f/.test(token) || token === "--force"));
  if (!wholesale) return null;

  const dirty = changes();
  if (dirty.length === 0) return null;
  const listed = dirty.slice(0, 8).join(", ");
  const more = dirty.length > 8 ? `, and ${dirty.length - 8} more` : "";
  return (
    `\`${segment}\` would discard ${dirty.length} uncommitted change${dirty.length === 1 ? "" : "s"} in this checkout ` +
    `(${listed}${more}), and AGENTS.md's Parallel-work section assumes some of them may belong to another session. ` +
    `Commit yours as a WIP first, or move the experiment to a \`git worktree\`; on a clean tree this command passes.`
  );
}

/**
 * The reason this command is refused, or null. Exported for the tests: what matters about
 * this guard is not that it blocks but that it never blocks something legitimate — a guard
 * that cries wolf gets worked around, and then it protects nothing.
 *
 * `changes` is how the tests stand in a working tree without needing one on disk.
 */
export function violationFor(
  command,
  scripts = packageScripts(),
  { changes = workingTreeChanges, runOf = actionsRun } = {},
) {
  const live = withoutInertText(command);
  if (unboundedWait(live)) {
    return (
      "This wait loop's only exit is its success marker: if the thing it waits for never comes, it waits forever. " +
      "Bound it: `timeout 300 sh -c 'until <check>; do sleep 5; done' || <what to do when it never came>`, or count tries " +
      "(`n=0; until <check> || [ $n -ge 60 ]; do n=$((n+1)); sleep 5; done`)."
    );
  }
  for (const segment of segments(live)) {
    const playbook = playbookViolation(segment);
    if (playbook) return playbook;

    const pnpmScript = segment.match(/^pnpm\s+(?:run\s+)?([\w:.-]+)\b/);
    if (pnpmScript && scripts.has(pnpmScript[1]) && hasBareDoubleDash(segment)) {
      return (
        `\`${segment}\` — pnpm forwards that bare \`--\` into the underlying command instead of consuming it, ` +
        `so vitest/playwright see their own \`--\` and silently drop every flag after it. Nothing errors; the ` +
        `filters are ignored and the full run happens instead. Pass the arguments directly: ` +
        `\`pnpm ${pnpmScript[1]} ${segment
          .split(/\s+/)
          .filter((token) => token !== "--")
          .slice(2)
          .join(" ")}\`.`
      );
    }

    const stash = segment.match(/^git\s+stash(?:\s+([\w-]+))?/);
    if (stash) {
      const subcommand = stash[1];
      const isBare = subcommand === undefined;
      const isPop = subcommand === "pop";
      const isUnlabelledPush = subcommand === "push" && !/\s-m\b|--message\b/.test(segment);
      if (isBare || isPop || isUnlabelledPush) {
        return (
          `\`${segment}\` — the stash stack is shared with the main checkout and every other worktree on this ` +
          `machine, and another session may push or pop it while you work. ${isPop ? "`pop` takes whatever is on top, which may be their work, and drops the entry either way." : "An unlabelled entry is one you cannot find again once somebody else pushes on top of it."} ` +
          `Prefer a temporary WIP commit. If you must stash: \`git stash push -u -m "<unique-tag>"\`, capture your ` +
          `entry's sha from \`git stash list --format='%H %gs'\`, and restore with \`git stash apply <sha>\`.`
        );
      }
    }

    if (
      /\|\s*(tail|head)\b/.test(segment) &&
      LONG_RUNNING.some((pattern) => pattern.test(segment))
    ) {
      return (
        `\`${segment}\` — never pipe a long-running command through \`tail\` or \`head\`. Neither can flush, so ` +
        `if this outlives its tool timeout and is moved to the background, its output file stays *empty* rather ` +
        `than filling in as it runs, and anything waiting on that file waits forever (AGENTS.md's hard rule; the ` +
        `nine-hour wait-loop of 2026-08-15 started here). Redirect to a file and read it instead — ` +
        `\`${withoutRedirection(segment.split("|")[0])} > /tmp/out.txt 2>&1\` — or filter with \`grep --line-buffered\`.`
      );
    }

    const wholeSuite = wholeSuiteViolation(segment, scripts);
    if (wholeSuite) return wholeSuite;

    const printed = segment
      .split("|")
      .map((part) => part.trim())
      .find((part) => PRINTERS.test(part) && GENERATED_ARTIFACT.test(part));
    if (printed) {
      return (
        `\`${printed}\` prints a generated artifact whole — the lockfile, build output, a Drizzle snapshot or a ` +
        `Playwright report is thousands of lines nobody reads (AGENTS.md, "Context economy"). For a specific ` +
        `lookup, \`grep -n\` it for the line you need; \`src/db/schema/\` is the schema's source of truth.`
      );
    }

    const discard = discardViolation(segment, changes);
    if (discard) return discard;

    const cancel = cancelViolation(segment, runOf);
    if (cancel) return cancel;
  }

  const envRead = envFileRead(command);
  if (envRead) {
    return (
      `\`${envRead}\` reads an environment file, which holds live keys; the Read tool is denied ` +
      `these files and the shell is not the way round it. \`config/env-registry.mjs\` says what each key is ` +
      `and who supplies it, \`.env.example\` lists them with no values, and \`pnpm check:repo env\` says which are blank.`
    );
  }
  return null;
}

/** The reporter each focused run gets when it names none. */
const QUIET_REPORTER = {
  test: "--reporter=dot",
  e2e: "--reporter=line",
  "e2e:run": "--reporter=line",
};

/**
 * The command with a quiet reporter written in, or null to leave it as typed. A focused
 * `pnpm test <file>` or `pnpm e2e <spec>` with no reporter prints every passing case; the
 * quiet form is mechanical, so the hook writes it in instead of costing the session a run it
 * has to read past.
 *
 * Only one simple command, never a chain, pipe, substitution or background job: a rewrite that
 * has to guess which half of the session's own composition to touch will one day touch the
 * wrong one. And never a command `violationFor` refuses, which keeps its refusal.
 */
export function quietFormFor(command, scripts = packageScripts()) {
  const trimmed = command.trim();
  // Same length as `trimmed`, with quoted text and heredocs blanked: what the shell would run.
  const live = withoutInertText(trimmed);
  if (/[|;&\n`]|\$\(/.test(live.replace(/\d?>&\d/g, ""))) return null;
  if (violationFor(trimmed, scripts, { changes: () => [] })) return null;

  const body = withoutEnvAssignments(live.split(/\s+/));
  if (body[0] !== "pnpm") return null;
  const name = body[1] === "run" ? body[2] : body[1];
  const reporter = QUIET_REPORTER[name];
  if (!reporter || !scripts.has(name)) return null;
  if (/(^|\s)--reporter(=|\s|$)/.test(live)) return null;

  const redirect = live.search(/\s\d?>/);
  if (redirect === -1) return `${trimmed} ${reporter}`;
  return `${trimmed.slice(0, redirect)} ${reporter}${trimmed.slice(redirect)}`;
}

async function main() {
  let payload = "";
  for await (const chunk of process.stdin) payload += chunk;

  const parsed = JSON.parse(payload);
  if (parsed.tool_name !== "Bash") return;
  const command = parsed.tool_input?.command;
  if (typeof command !== "string") return;

  const reason = violationFor(command);
  if (!reason) {
    const quiet = quietFormFor(command);
    if (quiet) {
      // No permissionDecision: an "allow" would wave the command past the permission
      // system, and the rewrite only changes how much it prints.
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            updatedInput: { ...parsed.tool_input, command: quiet },
          },
        }),
      );
    }
    return;
  }

  recordRefusal("guard-bash", reason, { session: parsed.session_id });
  console.error(`Refused by scripts/guard-bash.mjs: ${reason}`);
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch {
    // Fail open, always and deliberately. See the module comment.
    process.exit(0);
  }
}
