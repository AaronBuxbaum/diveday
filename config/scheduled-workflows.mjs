/** @typedef {{ name: string, path: string, since: string, url: string, streak?: number, waiting?: boolean }} RedWorkflow */

/**
 * Which scheduled GitHub workflows are red or stuck waiting, from GitHub's own run objects. Pure, and
 * read by two callers that must agree: the session doctor (`scripts/scheduled-runs.mjs`) and the
 * platform health page (`src/features/platform/platform-health`).
 */

/** A conclusion that means the workflow did not do its job. `cancelled` and `skipped` do not count. */
const RED = new Set(["failure", "timed_out", "startup_failure"]);
/** How long a run may wait on an approval before a session says so. */
const WAITING_TOO_LONG_MS = 24 * 60 * 60_000;

/** The fields this module reads, from GitHub's run objects, newest first. A run held for an approval reads as `waiting`. */
export function slimRuns(runs) {
  return runs
    .filter((run) => run.status === "completed" || run.status === "waiting")
    .map((run) => ({
      name: run.name,
      path: run.path,
      conclusion: run.status === "waiting" ? "waiting" : run.conclusion,
      createdAt: run.created_at,
      url: run.html_url,
    }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/**
 * Each workflow whose two newest scheduled runs both went red, given `slimRuns`' shape:
 * `{ name, path, streak, since, url }`, where `streak` counts the red runs back to the last green
 * one (as far as the page goes), `since` is the day of the oldest of them, and `url` the newest.
 * A workflow with a run waiting on an approval for over a day is `{ name, path, waiting: true,
 * since, url }` instead. Null in, null out.
 */
export function redScheduledWorkflows(runs, now = Date.now()) {
  if (!Array.isArray(runs)) return null;
  const byPath = new Map();
  const newestFirst = [...runs].sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)),
  );
  const waiting = new Map();
  for (const run of newestFirst) {
    if (run.conclusion === "waiting") {
      const age = now - Date.parse(String(run.createdAt));
      if (age > WAITING_TOO_LONG_MS && !waiting.has(run.path)) waiting.set(run.path, run);
      continue;
    }
    if (run.conclusion === "cancelled" || run.conclusion === "skipped") continue;
    if (!byPath.has(run.path)) byPath.set(run.path, []);
    byPath.get(run.path).push(run);
  }
  /** @type {RedWorkflow[]} */
  const red = [...waiting.values()].map((run) => ({
    name: run.name,
    path: run.path,
    waiting: true,
    since: String(run.createdAt).slice(0, 10),
    url: run.url,
  }));
  for (const [workflowPath, list] of byPath) {
    let streak = 0;
    while (streak < list.length && RED.has(list[streak].conclusion)) streak += 1;
    if (streak < 2) continue;
    red.push({
      name: list[0].name,
      path: workflowPath,
      streak,
      since: String(list[streak - 1].createdAt).slice(0, 10),
      url: list[0].url,
    });
  }
  return red.sort((a, b) => (b.streak ?? 0) - (a.streak ?? 0) || a.name.localeCompare(b.name));
}
