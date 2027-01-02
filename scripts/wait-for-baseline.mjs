#!/usr/bin/env node
// Settles the reg-suit baseline on a snapshot that actually exists: walks past
// an expected key that has no snapshot to the nearest first-parent ancestor
// that does. Bounded, and never fatal.
//
// Why walk at all. `scripts/reg-suit-keys.mjs` names the expected key from the
// git graph (the parent commit, the fork point from the default branch), and
// the graph does not know which commits published. Two things leave a commit
// with no snapshot: a change that touched only docs, Markdown or `.claude/`
// skips the visual half of CI outright (the `changes` gate in ci.yml), and a
// push to main whose run was cancelled or lost a capture shard published
// nothing. In both cases the old behaviour was to compare against nothing and
// report every surface as *new* under `Changed: 0` — on 2026-09-01, five
// cancelled main runs in a row left the next one reporting 696 new, 0
// compared, and visual regression blind repo-wide. Comparing against an older
// ancestor is honest in a way that is stated: a diff may include main's own
// movement between the two commits, and the warning and the sticky comment say
// exactly which commit it is.
//
// **There used to be a wait here, and there is not any more.** A stacked
// layer's baseline was the layer below's head, and the only run that publishes
// that commit is the layer below's own — so this script polled S3 for up to
// twenty minutes hoping to see it, and `visual-report` carried a 35-minute
// timeout to contain the poll. A stacked layer is now keyed to the stack's
// fork point from the default branch, which `main`'s own run published long
// ago, so there is nothing left to wait for: every key this script is handed
// is either already in the bucket or never coming (ADR
// 20261003-every-stack-layer-runs-ci). The walk below is what remains,
// and it was always the half that ran on every event.
//
// Two rules, in order of importance:
//   1. **It is never the reason a run goes red.** Every path exits 0. An S3
//      hiccup, a malformed report, a git call that throws: warn, and let the
//      compare run. `scripts/visual-pr-comment.mjs` already says "NOTHING WAS
//      COMPARED" in those words when nothing resolved.
//   2. **It always ends.** No poll, no deadline to get wrong, and a walk
//      bounded at `DEFAULT_MAX_ANCESTORS`. A wait whose only exit is a success
//      marker is the nine-hour loop AGENTS.md was written around, and the
//      surest way not to write one again is to have nothing to wait for.
//
// The walk checks `out.json` alone. A snapshot it settles on that turns out to be missing an
// image is handed over again, to the nearest main-owned snapshot before it, by the prepare step
// (`prepareNearestBaseline` in scripts/visual-prepare-baseline.mjs, issue #3968).
//
// It needs no AWS credentials: the bucket serves these objects publicly, which
// is the same door `scripts/visual-report.mjs` and the sticky PR comment use.
import { appendFileSync } from "node:fs";
import process from "node:process";

import { gitReader } from "./reg-suit-keys.mjs";
import { DEFAULT_BUCKET } from "./visual-report-lib.mjs";

/** A reg-suit key is a full commit sha; anything else is a bug, not a baseline. */
const COMMIT_SHA = /^[0-9a-f]{40}$/;
/** S3 bucket naming rules, enough of them to keep a bad value out of a URL host. */
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** How long a single HTTP probe may take before it is abandoned. */
const REQUEST_TIMEOUT_MS = 20_000;
async function publishedSnapshot(bucket, key, { fetchImpl }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`https://${bucket}.s3.amazonaws.com/${key}`, {
      method: "HEAD",
      signal: controller.signal,
    });
    // This bucket serves every existing baseline marker publicly but does not
    // grant public ListBucket. S3 therefore returns 403, rather than 404, for
    // a missing key. Treat only those two statuses as absent; an outage or
    // other response must not be mistaken for proof that no versioned marker
    // exists.
    if (res.status === 403 || res.status === 404) return { kind: "absent" };
    if (!res.ok) return { kind: "unavailable", status: res.status };
    const metadataVersion = res.headers?.get("x-amz-meta-diveday-snapshot-version");
    // Unversioned markers identify the old snapshot format. They are observed
    // only to allow a one-time baseline reset, never returned as baselines.
    if (metadataVersion === null || metadataVersion === undefined) return { kind: "legacy" };
    if (!/^[0-9a-f]{64}$/u.test(metadataVersion)) {
      return { kind: "malformed" };
    }
    // Who published it. A marker on main carries no pull request number (reg-suit-publish-bundle
    // writes `diveday-pr-number` only for a pull request's own run).
    const prNumber = res.headers?.get("x-amz-meta-diveday-pr-number");
    const owner =
      prNumber === null || prNumber === undefined || prNumber === "None" ? "main" : "pr";
    return { kind: "versioned", version: metadataVersion, owner };
  } catch (error) {
    return { kind: "unavailable", error };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The ancestor walk and the expected key take a baseline from main's own publications only. A
 * pull request's marker carries `actualBlobs` hashes the prepare step trusts to pass captures
 * unseen, so one found where main's snapshot should be is skipped like an absent one. (A stacked
 * layer's baseline is its lower layer's pull request marker by design; `layerBelowBaseline` takes
 * that on its own terms.)
 */
function mainOwned(published) {
  if (published.kind !== "versioned" || published.owner === "main") return published;
  return { kind: "foreign" };
}

/** How far back the ancestor walk looks before giving up. Forty first-parent
 *  commits on main is a few days of merges; a gap wider than that is a
 *  pipeline outage, not a skipped docs commit, and deserves the loud path. */
export const DEFAULT_MAX_ANCESTORS = 40;

/**
 * The nearest commit at or before `key` (first-parent, so a walk along main
 * stays on main) whose versioned snapshot is published, or null when none
 * within `maxAncestors` is. When only unversioned markers are found and every
 * probe is definitive, returns a freshStart signal so the caller can publish
 * the new baseline once. A timeout, server error, or malformed marker blocks
 * freshStart because it cannot prove that no versioned baseline exists.
 *
 * `skipped` counts the commits walked past: 0 means `key` itself is
 * published and nothing changes. The check is `out.json` alone rather than
 * the full-baseline check `waitForBaseline` does — that one guards a race
 * against an upload in flight, and an ancestor's upload finished long ago.
 *
 * @param git a reader taking an argv array and returning stdout, throwing on failure
 */
export async function nearestPublishedAncestor({
  bucket,
  key,
  git,
  maxAncestors = DEFAULT_MAX_ANCESTORS,
  fetchImpl = fetch,
}) {
  const current = mainOwned(await publishedSnapshot(bucket, `${key}/out.json`, { fetchImpl }));
  if (current.kind === "versioned") return { key, skipped: 0, version: current.version };
  let legacyFound = current.kind === "legacy";
  let unresolvedFound = current.kind === "malformed" || current.kind === "unavailable";
  let ancestors;
  try {
    ancestors = git(["rev-list", "--first-parent", `--max-count=${maxAncestors}`, `${key}^`])
      .split("\n")
      .map((line) => line.trim())
      .filter((sha) => COMMIT_SHA.test(sha));
  } catch {
    return null;
  }
  for (const [index, sha] of ancestors.entries()) {
    const published = mainOwned(await publishedSnapshot(bucket, `${sha}/out.json`, { fetchImpl }));
    if (published.kind === "versioned") {
      return { key: sha, skipped: index + 1, version: published.version };
    }
    if (published.kind === "legacy") legacyFound = true;
    if (published.kind === "malformed" || published.kind === "unavailable") {
      unresolvedFound = true;
    }
  }
  if (legacyFound && !unresolvedFound) {
    return { key: null, skipped: ancestors.length + 1, version: null, freshStart: true };
  }
  return null;
}

function appendEnv(file, lines) {
  if (!file) return;
  appendFileSync(file, `${lines.join("\n")}\n`);
}

function appendOutput(file, lines) {
  if (!file) return;
  appendFileSync(file, `${lines.join("\n")}\n`);
}

/** @param {{ key: string, version: string | null, note?: string }} baseline */
export function baselineEnvironment({ key, version, note }) {
  const lines = [`REG_EXPECTED_KEY=${key}`];
  if (version) {
    lines.push(`REG_EXPECTED_VERSION=${version}`);
  } else {
    lines.push("REG_EXPECTED_VERSION=");
  }
  if (note) lines.push(`REG_BASELINE_NOTE=${note}`);
  return lines;
}

/**
 * A stacked layer's own baseline: the commit of the layer below that this branch contains
 * (`merge-base` of the PR's base and head shas), but only when that commit's snapshot is already
 * published. Then the diff is this layer's own change instead of the whole stack's since `main`,
 * which on 2026-10-12 was ~926 changed captures per layer, most of them other layers' work, and
 * the costliest triage sessions spent tokens on. Never waits: an unpublished layer below falls
 * back to the fork point from `main`, exactly as before (ADR 20261012-visual-baseline-layer-below).
 *
 * Returns `{ key, note }`, or null to keep the fork point.
 */
export async function layerBelowBaseline({
  bucket,
  baseRef,
  baseSha,
  headSha,
  defaultBranch,
  key,
  git,
  fetchImpl = fetch,
}) {
  if (
    !baseRef ||
    baseRef === defaultBranch ||
    !COMMIT_SHA.test(baseSha ?? "") ||
    !COMMIT_SHA.test(headSha ?? "")
  ) {
    return null;
  }
  let below;
  try {
    below = git(["merge-base", baseSha, headSha]).trim();
  } catch {
    return null;
  }
  if (!COMMIT_SHA.test(below) || below === key) return null;
  const published = await publishedSnapshot(bucket, `${below}/out.json`, { fetchImpl });
  if (!published?.version) return null;
  return {
    key: below,
    version: published.version,
    note:
      `Compared against the layer below (${baseRef} at ${below.slice(0, 7)}), so these changes ` +
      "are this layer's own.",
  };
}

async function main() {
  const bucket = process.env.REG_SUIT_S3_BUCKET_NAME || DEFAULT_BUCKET;
  const key = process.env.REG_EXPECTED_KEY;

  if (!key || !COMMIT_SHA.test(key)) {
    console.log(
      `wait-for-baseline: no expected key to settle (got "${key ?? ""}") — nothing to do, and the ` +
        "compare will report that it had no baseline.",
    );
    return;
  }
  if (!BUCKET_NAME.test(bucket)) {
    console.log(`wait-for-baseline: "${bucket}" is not a bucket name — nothing to settle.`);
    return;
  }

  const layer = await layerBelowBaseline({
    bucket,
    baseRef: process.env.PR_BASE_REF,
    baseSha: process.env.PR_BASE_SHA,
    headSha: process.env.PR_HEAD_SHA,
    defaultBranch: process.env.DEFAULT_BRANCH || "main",
    key,
    git: gitReader(),
  });
  if (layer) {
    console.log(`wait-for-baseline: ${layer.note} Comparing against ${layer.key}.`);
    appendEnv(
      process.env.GITHUB_ENV,
      baselineEnvironment({ key: layer.key, version: layer.version, note: layer.note }),
    );
    return;
  }
  const nearest = await nearestPublishedAncestor({ bucket, key, git: gitReader() });
  if (!nearest) {
    console.log(
      `::warning title=No baseline within reach::Neither ${key} nor any of its ${DEFAULT_MAX_ANCESTORS} ` +
        "first-parent ancestors has a published snapshot. This run's surfaces will be reported as " +
        "*new* rather than compared, and its Changed count means nothing. Re-run a green main run's " +
        "failed jobs to publish a baseline, then re-run this job.",
    );
    return;
  }
  if (nearest.freshStart) {
    const note =
      "No versioned baseline exists; unversioned visual snapshots were ignored and this run starts fresh.";
    console.log(`::notice title=Fresh visual baseline::${note}`);
    appendEnv(process.env.GITHUB_ENV, baselineEnvironment({ key: "", version: null, note }));
    appendOutput(process.env.GITHUB_OUTPUT, [`fresh_start=true`, `note=${note}`]);
    return;
  }
  if (nearest.skipped === 0) {
    console.log(`wait-for-baseline: the baseline for ${key} is published. Comparing.`);
    appendEnv(
      process.env.GITHUB_ENV,
      baselineEnvironment({ key: nearest.key, version: nearest.version }),
    );
    return;
  }
  const note =
    `Baseline is ${nearest.key.slice(0, 7)}, ${nearest.skipped} commit(s) before ${key.slice(0, 7)}, ` +
    "which published no snapshot (a docs-only change, or a main run that was cancelled or lost a " +
    "capture shard). Any surface main itself moved between the two commits is reported here as " +
    "this run's.";
  console.log(
    `::warning title=Baseline resolved to an ancestor::${note} Comparing against ${nearest.key}.`,
  );
  appendEnv(
    process.env.GITHUB_ENV,
    baselineEnvironment({ key: nearest.key, version: nearest.version, note }),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    // Rule 1. Losing the race is the status quo; this script failing must never
    // be worse than not having it.
    console.log(
      `::warning title=Baseline resolution failed::wait-for-baseline could not check S3 or git (${error.message}). ` +
        "Comparing anyway; read the sticky visual summary to see whether a baseline resolved.",
    );
  });
}
