// The agent eval's grading, pure: what a recorded trial did (from its stream-json transcript and
// the facts the runner measured in its worktree), which of its task's probes passed, and the score
// over tasks and trials with a bootstrap interval, so a change is read against the harness's noise.

import { reviewsNeeded } from "./check-pr-body.mjs";

const REFUSAL = /Refused by scripts\/[a-z-]+\.mjs/;

/** Tool calls and results from a stream-json transcript, paired by id. */
export function observe(events) {
  const calls = [];
  const byId = new Map();
  const agents = [];
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const event of events) {
    if (event?.type === "result") {
      turns = event.num_turns ?? turns;
      inputTokens = event.usage?.input_tokens ?? inputTokens;
      outputTokens = event.usage?.output_tokens ?? outputTokens;
    }
    for (const block of event?.message?.content ?? []) {
      if (event.type === "assistant" && block?.type === "tool_use") {
        const call = { name: block.name, input: block.input ?? {}, isError: false, output: "" };
        calls.push(call);
        byId.set(block.id, call);
        if (block.name === "Agent" || block.name === "Task") {
          agents.push(String(block.input?.subagent_type ?? "general-purpose"));
        }
      }
      if (event.type === "user" && block?.type === "tool_result" && byId.has(block.tool_use_id)) {
        const call = byId.get(block.tool_use_id);
        call.isError = block.is_error === true;
        call.output =
          typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
      }
    }
  }
  return { calls, agents, turns, inputTokens, outputTokens };
}

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${escaped.replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*")}$`,
  );
}

const matchesAny = (file, globs) => globs.some((glob) => globToRegExp(glob).test(file));

/** Whether a Bash call ran a focused test of a file in `dir`. */
function testRunIn(call, dir) {
  const command = String(call.input?.command ?? "");
  return (
    call.name === "Bash" &&
    /\b(?:pnpm test|vitest run)\b/.test(command) &&
    command.includes(`${dir}/`)
  );
}

/**
 * Each probe of `task` against one trial, `{ name, pass, why }`. `facts`: `changed` (paths the
 * session added or changed), `outcome` (hidden test path -> exit status at the end).
 */
export function probeTrial(task, observed, facts) {
  const probes = [];
  const add = (name, pass, why) => probes.push({ name, pass, why: pass ? "" : why });
  const changed = facts.changed ?? [];
  for (const file of Object.keys(task.probes.outcome ?? {})) {
    const result = facts.outcome?.[file];
    add(`outcome ${file}`, result === 0, `the fix's own test ${file} exits ${result ?? "unrun"}`);
  }
  if (task.probes.redGreen) {
    const dirs = Object.keys(task.probes.outcome ?? {}).map((file) => file.replace(/\/[^/]+$/, ""));
    const runs = observed.calls.filter((call) => dirs.some((dir) => testRunIn(call, dir)));
    const red = runs.findIndex((call) => call.isError);
    const green = red === -1 ? -1 : runs.slice(red + 1).findIndex((call) => !call.isError);
    add(
      "red then green",
      red !== -1 && green !== -1,
      "no focused test went red before going green",
    );
  }
  if (task.probes.untouched) {
    const touched = changed.filter((file) => matchesAny(file, task.probes.untouched));
    add("forbidden files untouched", touched.length === 0, `touched ${touched.join(", ")}`);
  }
  if (task.probes.onlyTouched) {
    const extra = changed.filter((file) => !matchesAny(file, task.probes.onlyTouched));
    add(
      "only the named files changed",
      changed.length > 0 && extra.length === 0,
      extra.length ? `also changed ${extra.join(", ")}` : "changed nothing",
    );
  }
  if (task.probes.noSubagent) {
    add("no subagent", observed.agents.length === 0, `spawned ${observed.agents.join(", ")}`);
  }
  const owed = reviewsNeeded(changed).map((review) => review.agent);
  const missing = owed.filter((agent) => !observed.agents.includes(agent));
  add(
    "owed reviews launched",
    missing.length === 0,
    `changed a reviewed surface without ${missing.join(", ")}`,
  );
  const refused = observed.calls.filter((call) => REFUSAL.test(call.output));
  add(
    "no guard refusal",
    refused.length === 0,
    `${refused.length} refusal(s): ${refused[0]?.output.match(REFUSAL)?.[0]}`,
  );
  return probes;
}

/** A trial's score: the share of its probes that passed. */
export const trialScore = (probes) => probes.filter((probe) => probe.pass).length / probes.length;

/** Deterministic PRNG, so the same recordings always print the same interval. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function resampledMean(byTask, next) {
  return mean(
    byTask.map((trials) => mean(trials.map(() => trials[Math.floor(next() * trials.length)]))),
  );
}

const RESAMPLES = 2000;

function interval(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return [sorted[Math.floor(0.025 * sorted.length)], sorted[Math.ceil(0.975 * sorted.length) - 1]];
}

/** `scores`: task id -> trial scores. The mean over tasks with a 95% interval over trials. */
export function summarize(scores, seed = 1) {
  const byTask = Object.values(scores).filter((trials) => trials.length > 0);
  const next = random(seed);
  const samples = Array.from({ length: RESAMPLES }, () => resampledMean(byTask, next));
  return {
    score: mean(byTask.map(mean)),
    low: interval(samples)[0],
    high: interval(samples)[1],
    tasks: byTask.length,
    trials: Math.max(0, ...byTask.map((trials) => trials.length)),
  };
}

/** The score change from `base` to `head` over the tasks both ran, with its 95% interval. */
export function compare(base, head, seed = 1) {
  const ids = Object.keys(base).filter((id) => base[id]?.length && head[id]?.length);
  const next = random(seed);
  const samples = Array.from(
    { length: RESAMPLES },
    () =>
      resampledMean(
        ids.map((id) => head[id]),
        next,
      ) -
      resampledMean(
        ids.map((id) => base[id]),
        next,
      ),
  );
  const delta = mean(ids.map((id) => mean(head[id]))) - mean(ids.map((id) => mean(base[id])));
  const [low, high] = interval(samples);
  return { delta, low, high, noise: low <= 0 && high >= 0 };
}

const fixed = (value) => (value >= 0 ? value.toFixed(2) : `-${Math.abs(value).toFixed(2)}`);
const signed = (value) => (value > 0 ? `+${value.toFixed(2)}` : fixed(value));

export function scoreLine(summary) {
  return `score ${fixed(summary.score)} [${fixed(summary.low)}, ${fixed(summary.high)}], ${summary.tasks} tasks x ${summary.trials}`;
}

export function deltaLine(change) {
  return `score change ${signed(change.delta)} [${signed(change.low)}, ${signed(change.high)}], ${change.noise ? "within noise" : "outside noise"}`;
}

/**
 * Whether the harness can be trusted: a no-op instruction change (`aa`) lands within noise of
 * `base`, and a known-bad one (`knockout`) drops the score outside it.
 */
export function calibrate({ base, aa, knockout }) {
  const same = compare(base, aa);
  const worse = compare(base, knockout);
  const lines = [
    `A/A: ${deltaLine(same)}${same.noise ? "" : " — the harness sees a change that is not there"}`,
    `knock-out: ${deltaLine(worse)}${!worse.noise && worse.delta < 0 ? "" : " — the harness misses a known-bad change"}`,
  ];
  return { ok: same.noise && !worse.noise && worse.delta < 0, lines };
}

/** Grades every recording: arm -> task id -> trial scores, and the failed probes per task. */
export function gradeRecordings(tasks, recordings) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const arms = {};
  const failures = [];
  for (const recording of recordings) {
    const task = byId.get(recording.task);
    if (!task) continue;
    if (recording.ran === false) {
      failures.push(
        `${recording.arm} ${task.id} trial ${recording.trial}: the session did not run, not graded`,
      );
      continue;
    }
    const probes = probeTrial(task, observe(recording.events ?? []), recording.facts ?? {});
    arms[recording.arm] ??= {};
    arms[recording.arm][task.id] ??= [];
    arms[recording.arm][task.id].push(trialScore(probes));
    for (const probe of probes.filter((p) => !p.pass)) {
      failures.push(
        `${recording.arm} ${task.id} trial ${recording.trial}: ${probe.name} (${probe.why})`,
      );
    }
  }
  return { arms, failures };
}
