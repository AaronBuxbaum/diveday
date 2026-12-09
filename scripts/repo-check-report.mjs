// What `check-repo.mjs` leaves behind on CI: the failing guards by name, in the job summary and
// as a JSON artifact, and the ledger those artifacts fold into, so every guard's last refusal can
// be read and a guard that refuses nothing can be deleted ("guards must earn their place").

/** Where a guard's reasoning is written up, one short file per guard. */
export const GUARD_DOCS = "docs/agents/repo-checks";

/**
 * The line a failing guard ends with: the path of its own write-up, when it has one. A red guard
 * sends a session to that one file, never to the whole set.
 */
export function guardDocLine(label, exists) {
  const doc = `${GUARD_DOCS}/${label}.md`;
  return exists(doc) ? `why: ${doc}` : "";
}

/** The JSON record of one run: every guard's name and whether it passed. */
export function checkRepoRecord(results, { sha = "", ref = "", at = new Date() } = {}) {
  return {
    sha,
    ref,
    at: at.toISOString(),
    failed: results.filter((result) => result.code !== 0).map((result) => result.label),
    passed: results.filter((result) => result.code === 0).map((result) => result.label),
  };
}

/** The job-summary Markdown: the failing guards, each with its first line of output. */
export function checkRepoSummary(results) {
  const failed = results.filter((result) => result.code !== 0);
  if (failed.length === 0) return `check:repo: all ${results.length} guards passed.\n`;
  const lines = [`### check:repo: ${failed.length} of ${results.length} guards failed`, ""];
  for (const result of failed) {
    const first = `${result.stderr}\n${result.stdout}`.trim().split("\n")[0] ?? "";
    lines.push(`- \`${result.label}\` (${result.scriptFile}): ${first.slice(0, 200)}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Folds `check-repo-results` records into the refusal ledger (`scripts/guard-refusals.json`): per
 * guard, the first run that ran it, the last run it failed and how many runs it failed. A guard no
 * longer in `guardIds` drops out, so a deleted guard leaves the ledger with its code. `scannedThrough`
 * is the newest artifact read, where the next fold starts.
 */
export function foldRefusals(ledger, records, guardIds, scannedThrough = ledger.scannedThrough) {
  const known = new Set(guardIds);
  const guards = {};
  for (const id of guardIds) {
    if (ledger.guards?.[id]) guards[id] = { ...ledger.guards[id] };
  }
  for (const record of [...records].sort((a, b) => a.at.localeCompare(b.at))) {
    const day = record.at.slice(0, 10);
    for (const id of [...(record.passed ?? []), ...(record.failed ?? [])]) {
      if (!known.has(id)) continue;
      guards[id] ??= { firstSeen: day, lastRefused: null, refusals: 0 };
      if (day < guards[id].firstSeen) guards[id].firstSeen = day;
    }
    for (const id of record.failed ?? []) {
      if (!known.has(id)) continue;
      guards[id].refusals += 1;
      if (!guards[id].lastRefused || day > guards[id].lastRefused) guards[id].lastRefused = day;
    }
  }
  const sorted = Object.fromEntries(Object.entries(guards).sort(([a], [b]) => a.localeCompare(b)));
  return { scannedThrough: scannedThrough ?? null, guards: sorted };
}

/**
 * The guards that have refused nothing in `days`: never refused and first seen before the cutoff,
 * or last refused before it. A guard the ledger has not seen yet is too new to judge.
 */
export function staleGuards(ledger, guardIds, { now = new Date(), days = 90 } = {}) {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  return guardIds
    .map((id) => ({ id, ...ledger.guards?.[id] }))
    .filter((row) => row.firstSeen && (row.lastRefused ?? row.firstSeen) < cutoff)
    .sort(
      (a, b) =>
        (a.lastRefused ?? "").localeCompare(b.lastRefused ?? "") || a.id.localeCompare(b.id),
    );
}
