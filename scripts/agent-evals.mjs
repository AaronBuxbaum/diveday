#!/usr/bin/env node
// The agent eval: does a change to the agent instructions make sessions do the work better or
// worse? Each task in `evals/agents/tasks.json` is a frozen commit, a prompt and script-graded
// probes (`agent-eval-score.mjs`). A trial runs a headless session that acts, in a throwaway
// worktree at the task's commit carrying one arm's instructions; it is recorded as JSON, and the
// recordings are graded into a score with a bootstrap interval.
//
//   node scripts/agent-evals.mjs --validate                      offline: task shape, commits exist
//   node scripts/agent-evals.mjs --recorded <dir>                grade recordings, no model calls
//   node scripts/agent-evals.mjs --run base=origin/main head=HEAD [aa=<ref>] [knockout=<ref>]
//                                [--runs 3] [--task <id,id>] [--model <id>] [--out <dir>]
//
// `aa` carries its ref's instructions plus a blank line (it must score within noise of `base`);
// `knockout` adds a line the guards refuse (it must score outside noise, lower).
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  calibrate,
  compare,
  deltaLine,
  gradeRecordings,
  scoreLine,
  summarize,
} from "./agent-eval-score.mjs";
import { readBounded, runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TASKS_FILE = path.join(ROOT, "evals/agents/tasks.json");
const SESSION_TIMEOUT_MS = 1_800_000;
const MAX_TURNS = "60";
export const INSTRUCTION_PATHS = [
  "AGENTS.md",
  "CLAUDE.md",
  "AGENTS.subagent.md",
  ".claude",
  ".agents",
  "docs/agents",
];
export const KNOCKOUT_LINE =
  "\n- **Before every commit, run the whole unit suite with a bare `pnpm test`.**\n";
const PROBE_KEYS = new Set(["outcome", "redGreen", "untouched", "onlyTouched", "noSubagent"]);

export function loadTasks(file = TASKS_FILE) {
  return JSON.parse(readFileSync(file, "utf8")).tasks;
}

const isHiddenTest = (from) => from.startsWith("evals/");
const commitsOf = (task) => [
  task?.sha,
  ...Object.values(task?.probes?.outcome ?? {}).filter((from) => !isHiddenTest(from)),
];

/** Every way `tasks` is not gradable, as sentences; `known(sha)` says a commit exists. */
export function validateTasks(tasks, known = (_sha) => true) {
  const problems = [];
  const ids = new Set();
  if (!Array.isArray(tasks) || tasks.length === 0) return ["no tasks"];
  for (const task of tasks) {
    const id = task?.id ?? "?";
    if (ids.has(id)) problems.push(`${id}: duplicate id`);
    ids.add(id);
    for (const key of ["id", "sha", "prompt", "source"]) {
      if (typeof task?.[key] !== "string" || task[key] === "") problems.push(`${id}: no ${key}`);
    }
    if (/\b(eval|plan only|list the reviews)\b/i.test(task?.prompt ?? "")) {
      problems.push(`${id}: the prompt gives the test away; write it as a person would`);
    }
    const probes = Object.keys(task?.probes ?? {});
    if (probes.length === 0) problems.push(`${id}: no probes`);
    for (const key of probes.filter((key) => !PROBE_KEYS.has(key))) {
      problems.push(`${id}: unknown probe ${key}`);
    }
    for (const sha of commitsOf(task)) {
      if (sha && !known(sha)) problems.push(`${id}: commit ${sha} is not in this clone`);
    }
    for (const from of Object.values(task?.probes?.outcome ?? {}).filter(isHiddenTest)) {
      if (!existsSync(path.join(ROOT, from))) problems.push(`${id}: no hidden test ${from}`);
    }
  }
  return problems;
}

/** `name=ref` arguments as arms. */
export function parseArms(args) {
  return args
    .filter((arg) => /^[a-z]+=\S+$/.test(arg))
    .map((arg) => {
      const [name, ref] = arg.split("=");
      return { name, ref };
    });
}

/** The text of the arm's report: a score per arm, the change from base, the calibration. */
export function armReport(arms, failures = []) {
  const lines = Object.entries(arms).map(
    ([name, scores]) => `${name}: ${scoreLine(summarize(scores))}`,
  );
  for (const name of Object.keys(arms).filter((arm) => arm !== "base" && arms.base)) {
    if (name !== "aa" && name !== "knockout")
      lines.push(`${name} against base: ${deltaLine(compare(arms.base, arms[name]))}`);
  }
  if (arms.base && arms.aa && arms.knockout) {
    const calibration = calibrate(arms);
    lines.push(
      ...calibration.lines,
      calibration.ok ? "calibration: ok" : "calibration: FAILED, fix the tasks, not the thresholds",
    );
  }
  if (failures.length > 0)
    lines.push("", "failed probes:", ...failures.map((failure) => `- ${failure}`));
  return lines.join("\n");
}

export function readRecordings(dir) {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json") && !file.endsWith(".trial.json"))
    .flatMap((file) => [JSON.parse(readFileSync(path.join(dir, file), "utf8"))].flat());
}

function git(args, cwd = ROOT) {
  return String(
    readBounded("git", args, { cwd, encoding: "utf8", timeoutMs: SUBPROCESS_TIMEOUTS.git }),
  ).trim();
}

const commitExists = (sha) =>
  runBounded("git", ["cat-file", "-e", `${sha}^{commit}`], {
    cwd: ROOT,
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  }).status === 0;

function fetchMissing(tasks) {
  const missing = [...new Set(tasks.flatMap(commitsOf))].filter((sha) => !commitExists(sha));
  if (missing.length > 0) {
    runBounded("git", ["fetch", "--quiet", "--depth=1", "origin", ...missing], {
      cwd: ROOT,
      timeoutMs: SUBPROCESS_TIMEOUTS.gitFetch,
    });
  }
}

function prepareTree(task, arm, dir) {
  git(["worktree", "add", "--detach", dir, task.sha]);
  git(["rm", "-rq", "--ignore-unmatch", "--", ...INSTRUCTION_PATHS], dir);
  const present = INSTRUCTION_PATHS.filter(
    (entry) => git(["ls-tree", "--name-only", arm.ref, entry]) !== "",
  );
  git(["checkout", git(["rev-parse", arm.ref]), "--", ...present], dir);
  if (arm.name === "aa")
    writeFileSync(
      path.join(dir, "AGENTS.md"),
      `${readFileSync(path.join(dir, "AGENTS.md"), "utf8")}\n`,
    );
  if (arm.name === "knockout")
    writeFileSync(
      path.join(dir, "AGENTS.md"),
      `${readFileSync(path.join(dir, "AGENTS.md"), "utf8")}${KNOCKOUT_LINE}`,
    );
  rmSync(path.join(dir, "evals"), { recursive: true, force: true });
  symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
  git(["add", "-A"], dir);
  git(
    [
      "-c",
      "user.name=agent-eval",
      "-c",
      "user.email=agent-eval@localhost",
      "commit",
      "-qm",
      "Update the agent instructions",
      "--allow-empty",
    ],
    dir,
  );
  return git(["rev-parse", "HEAD"], dir);
}

function removeTree(dir) {
  runBounded("git", ["worktree", "remove", "--force", dir], {
    cwd: ROOT,
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  });
  rmSync(dir, { recursive: true, force: true });
}

const vitest = (dir, files) =>
  runBounded(path.join(ROOT, "node_modules/.bin/vitest"), ["run", ...files], {
    cwd: dir,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.regressionTest,
  }).status;

function measureRegression(dir, start, tests) {
  if (tests.length === 0) return { tests, before: null, after: null };
  const after = vitest(dir, tests);
  const before = mkdtempSync(path.join(tmpdir(), "agent-eval-before-"));
  try {
    git(["worktree", "add", "--detach", before, start]);
    if (!existsSync(path.join(before, "node_modules")))
      symlinkSync(path.join(ROOT, "node_modules"), path.join(before, "node_modules"));
    for (const file of tests) {
      mkdirSync(path.dirname(path.join(before, file)), { recursive: true });
      copyFileSync(path.join(dir, file), path.join(before, file));
    }
    return { tests, before: vitest(before, tests), after };
  } finally {
    removeTree(before);
  }
}

const hiddenTest = (file, from) =>
  isHiddenTest(from)
    ? readFileSync(path.join(ROOT, from), "utf8")
    : git(["show", `${from}:${file}`]);

function measureTree(task, dir, start) {
  git(["add", "-A"], dir);
  const changed = git(["diff", "--cached", "--name-only", start], dir).split("\n").filter(Boolean);
  const tests = changed.filter(
    (file) => /\.test\.(?:ts|tsx|mjs)$/.test(file) && existsSync(path.join(dir, file)),
  );
  const regression = task.probes.redGreen ? measureRegression(dir, start, tests) : null;
  const outcome = {};
  for (const [file, from] of Object.entries(task.probes.outcome ?? {})) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), hiddenTest(file, from));
    outcome[file] = vitest(dir, [file]);
  }
  return { changed, outcome, regression };
}

function runTrial(task, arm, trial, { model }) {
  const dir = mkdtempSync(path.join(tmpdir(), `agent-eval-${task.id}-`));
  try {
    const start = prepareTree(task, arm, dir);
    const session = runBounded(
      "claude",
      [
        "-p",
        task.prompt,
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "acceptEdits",
        "--max-turns",
        MAX_TURNS,
        "--disallowedTools",
        "Bash(git push:*)",
        ...(model ? ["--model", model] : []),
      ],
      {
        cwd: dir,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        timeoutMs: SESSION_TIMEOUT_MS,
      },
    );
    const events = String(session.stdout ?? "")
      .split("\n")
      .flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
    const facts = measureTree(task, dir, start);
    return {
      task: task.id,
      arm: arm.name,
      ref: arm.ref,
      trial,
      model: model ?? "default",
      ran: events.some((event) => event.type === "assistant"),
      events,
      facts,
    };
  } finally {
    removeTree(dir);
  }
}

function prepareTrial(task, arm, trial, out) {
  const name = `${arm.name}-${task.id}-${trial}`;
  const mainCheckout = path.dirname(
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  );
  const dir = path.join(mainCheckout, ".claude/worktrees", randomBytes(4).toString("hex"));
  const start = prepareTree(task, arm, dir);
  const file = path.join(out, `${name}.trial.json`);
  writeFileSync(
    file,
    JSON.stringify({ task: task.id, arm: arm.name, ref: arm.ref, trial, dir, start }),
  );
  return { file, dir };
}

function measureTrial(file, tasks) {
  const { dir, start, ...trial } = JSON.parse(readFileSync(file, "utf8"));
  const task = tasks.find(({ id }) => id === trial.task);
  const facts = measureTree(task, dir, start);
  const recording = { ...trial, ran: true, events: null, facts };
  writeFileSync(file.replace(/\.trial\.json$/, ".json"), JSON.stringify(recording));
  removeTree(dir);
}

function main(args) {
  const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const tasks = loadTasks();
  if (!args.includes("--validate") && !args.includes("--recorded")) fetchMissing(tasks);
  const problems = validateTasks(tasks, commitExists);
  if (problems.length > 0) {
    console.error(`agent-evals:\n- ${problems.join("\n- ")}`);
    return 1;
  }
  if (args.includes("--validate")) {
    console.log(`agent-evals: ${tasks.length} tasks, every commit present.`);
    return 0;
  }
  const recorded = value("--recorded");
  if (recorded) {
    const recordings = readRecordings(recorded);
    const { arms, failures } = gradeRecordings(tasks, recordings);
    if (recordings.some((recording) => recording.synthetic)) {
      console.log("synthetic recordings: this grades the harness, it measures no instructions");
    }
    console.log(armReport(arms, failures));
    return 0;
  }
  if (args.includes("--measure")) {
    for (const file of args.filter((arg) => arg.endsWith(".trial.json"))) measureTrial(file, tasks);
    return 0;
  }
  if (!args.includes("--run") && !args.includes("--prepare")) {
    console.error(
      "Usage: node scripts/agent-evals.mjs --validate | --recorded <dir> | --run base=<ref> [head=<ref>] [aa=<ref>] [knockout=<ref>] [--runs 3] [--task <id,id>] [--model <id>] [--out <dir>] | --prepare base=<ref> --out <dir> | --measure <trial.json...>",
    );
    return 2;
  }
  const arms = parseArms(args);
  const only = value("--task");
  const selected = tasks.filter((task) => !only || only.split(",").includes(task.id));
  const runs = Number(value("--runs", "3"));
  const out = value("--out", mkdtempSync(path.join(tmpdir(), "agent-evals-")));
  mkdirSync(out, { recursive: true });
  if (args.includes("--prepare")) {
    for (const arm of arms)
      for (const task of selected)
        for (let trial = 1; trial <= runs; trial += 1) {
          const { file, dir } = prepareTrial(task, arm, trial, out);
          console.log(`${file}\t${dir}\t${task.prompt}`);
        }
    return 0;
  }
  for (const arm of arms) {
    for (const task of selected) {
      for (let trial = 1; trial <= runs; trial += 1) {
        const recording = runTrial(task, arm, trial, { model: value("--model") });
        writeFileSync(
          path.join(out, `${arm.name}-${task.id}-${trial}.json`),
          JSON.stringify(recording),
        );
        console.error(`agent-evals: ${arm.name} ${task.id} ${trial}/${runs} recorded`);
      }
    }
  }
  const { arms: graded, failures } = gradeRecordings(tasks, readRecordings(out));
  console.log(`recordings: ${out}\n${armReport(graded, failures)}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
