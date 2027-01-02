#!/usr/bin/env node
// Posts (or updates) the sticky reg-suit summary comment on a pull request, and
// writes the same summary to the job summary. Runs in CI only, from the
// `visual-report` job, which has pull-requests:write and no AWS identity.
//
// This is the only GitHub notifier. `regconfig.json` has no reg-suit GitHub
// plugin, so the trusted reporter posts both the comparison summary and the
// failure path without sharing a job with AWS credentials.
//
// Three rules govern this script:
//   1. It never fails the build. Every path exits 0; the workflow step is
//      `continue-on-error` on top of that. A visual diff is warned about
//      loudly, never blocked (ADR 20260802-visual-diff-pr-comment). It does
//      write one fact to `$GITHUB_OUTPUT` — `compared`, whether a comparison
//      happened at all — which the workflow's own final step turns into a red
//      check (issue #1137). That is the workflow failing the build, not this
//      script: a *diff* still only warns, and a run that compared *nothing* is
//      a different thing entirely.
//   2. It never needs `pnpm`. Bare `node` plus builtins only, so it still
//      reports when install or compare is what broke.
//   3. It never lies by omission. A truncated list says what it dropped, and a
//      run that compared nothing says so in those words.
import { appendFileSync } from "node:fs";
import process from "node:process";

import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";
import { publicationIdFromEnv } from "./visual-publication-id.mjs";
import {
  COMMENT_MARKER,
  changedSetDelta,
  commentIsCurrent,
  comparedAnything,
  DEFAULT_BUCKET,
  fetchFromBucket,
  formatPrComment,
  previousCommitFromComment,
  publicationReportStatus,
  snapshotVersionFromReport,
  summarizeReport,
  summaryFingerprint,
} from "./visual-report-lib.mjs";

const API = process.env.GITHUB_API_URL || "https://api.github.com";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--commit") args.commit = argv[++i];
    else if (arg === "--bucket") args.bucket = argv[++i];
    else if (arg === "--pr") args.pr = argv[++i];
    else if (arg === "--dry-run") args.dryRun = true;
    else {
      console.warn(`visual-pr-comment: ignoring unknown argument ${arg}`);
    }
  }
  return args;
}

// On a `pull_request` event GITHUB_SHA is the ephemeral merge commit, which is
// never a reg-suit key. The workflow checks out trusted base code and passes
// the PR head SHA explicitly, so PR-edited code never runs with the write token.
function resolveCommit(explicit) {
  if (explicit) return explicit;
  try {
    return readBounded("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      timeoutMs: SUBPROCESS_TIMEOUTS.git,
    }).trim();
  } catch {
    return process.env.GITHUB_SHA || "";
  }
}

/**
 * @param {string} path
 * @param {{ token: string | undefined, method?: string, body?: Record<string, unknown> }} options
 */
async function api(path, { token, method = "GET", body }) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GitHub API ${method} ${path} → HTTP ${res.status}: ${text.slice(0, 400)}`);
  }
  return text ? JSON.parse(text) : null;
}

async function findStickyComment(repo, pr, token) {
  // GitHub returns issue comments oldest-first, and ours is created on the
  // first push, so page 1 finds it on any realistic PR. Three pages of headroom
  // and then we give up and post a fresh one rather than paginate forever.
  for (let page = 1; page <= 3; page++) {
    const comments = await api(`/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`, {
      token,
    });
    const match = comments.find((comment) => comment.body?.includes(COMMENT_MARKER));
    if (match) return match;
    if (comments.length < 100) return null;
  }
  return null;
}

/**
 * One `key=value` line into `$GITHUB_OUTPUT`, or nothing outside CI. Values
 * here are a fixed verdict string and a boolean, so the multiline delimiter
 * form is not needed.
 */
function writeStepOutput(key, value) {
  if (!process.env.GITHUB_OUTPUT) return;
  try {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  } catch (err) {
    console.warn(`visual-pr-comment: could not write step output ${key} — ${err.message}`);
  }
}

/**
 * The previous head's summary, read from its own `out.json` — never from the
 * comment, whose lists are truncated to ten names (issue #1928). Any failure
 * (no sha, a 404, a bad parse, a network error) is `null`: the delta section is
 * dropped, and the comment it would have sat in still posts.
 */
async function previousSummary(bucket, previousCommit) {
  if (!previousCommit) return null;
  try {
    const fetched = await fetchFromBucket(bucket, `${previousCommit}/out.json`, {});
    if (!fetched.ok) {
      console.warn(
        `visual-pr-comment: no out.json for the previous head ${previousCommit} (${fetched.status}); no delta section.`,
      );
      return null;
    }
    return summarizeReport(JSON.parse(fetched.body.toString("utf8")));
  } catch (err) {
    console.warn(`visual-pr-comment: could not read the previous head's report — ${err.message}`);
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const bucket = args.bucket || process.env.REG_SUIT_S3_BUCKET_NAME || DEFAULT_BUCKET;
  const commit = resolveCommit(args.commit);
  const repo = process.env.GITHUB_REPOSITORY;
  const pr = args.pr || process.env.PR_NUMBER;
  const token = process.env.GITHUB_TOKEN;

  if (!commit) {
    console.warn("visual-pr-comment: could not resolve a commit sha; nothing to report.");
    return;
  }

  /** @type {{ publicationId?: string } | null} */
  let report = null;
  const fetched = await fetchFromBucket(bucket, `${commit}/out.json`, {}).catch(
    /** @returns {{ ok: false, status: string }} */
    (err) => ({ ok: false, status: `fetch failed (${err.message})` }),
  );
  if (fetched.ok) {
    try {
      report = JSON.parse(fetched.body.toString("utf8"));
    } catch (err) {
      console.warn(`visual-pr-comment: out.json for ${commit} did not parse — ${err.message}`);
    }
  } else {
    console.warn(
      `visual-pr-comment: no out.json for ${commit} in bucket "${bucket}" (${fetched.status}).`,
    );
  }

  let publicationNote = "";
  if (process.env.GITHUB_RUN_ID || process.env.GITHUB_RUN_ATTEMPT) {
    const expectedPublicationId = publicationIdFromEnv();
    const publicationStatus = publicationReportStatus(report, expectedPublicationId);
    if (report && publicationStatus === "superseded") {
      const message =
        `Visual report skipped: publication ${expectedPublicationId} was superseded by ` +
        `${report.publicationId}; the newer attempt owns this commit's report.`;
      writeStepOutput("verdict", "superseded");
      writeStepOutput("compared", "false");
      if (process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
      console.log(message);
      return;
    }
    if (publicationStatus !== "current") {
      report = null;
      publicationNote =
        "This run's visual report was not published or verified; an older report is not being " +
        "treated as current.";
    }
  }

  const summary = summarizeReport(report);
  // Written before anything that can throw — the GitHub API calls below, a
  // read-only fork token, an S3 blip. The workflow reads a *missing* output as
  // "not compared" too, which is the honest reading: this script dying before
  // it got here means nothing is known about the pixels either.
  writeStepOutput("verdict", summary.verdict);
  writeStepOutput("compared", String(comparedAnything(summary)));
  // Set by scripts/wait-for-baseline.mjs when it substituted an older baseline
  // for one that was never published; empty on the ordinary path.
  // And by the trusted publisher after it validates the selected captures
  // against the complete baseline inventory.
  const note = [process.env.REG_BASELINE_NOTE, process.env.VISUAL_SELECTION_NOTE, publicationNote]
    .filter(Boolean)
    .join(" ");

  // The comment this run will edit names the head it last reported on, which is
  // the only way to say what *entered* and *left* the changed set since then.
  const hasPrContext = Boolean(pr && repo && token);
  /** @type {{ id: number, body?: string } | null | undefined} */
  let existing = null;
  if (hasPrContext) {
    existing = await findStickyComment(repo, pr, token).catch((err) => {
      console.warn(`visual-pr-comment: could not read the existing comment — ${err.message}`);
      return undefined;
    });
  }
  const previousCommit = previousCommitFromComment(existing?.body);
  const delta = changedSetDelta({
    commit,
    summary,
    previousCommit,
    previousSummary:
      previousCommit && previousCommit !== commit
        ? await previousSummary(bucket, previousCommit)
        : null,
  });
  const body = formatPrComment({
    commit,
    bucket,
    summary,
    snapshotVersion: snapshotVersionFromReport(report),
    note,
    delta,
    // This value comes only from the trusted publisher's workflow output.
    // The formatter also requires the report verdict to be no-baseline.
    freshBaselineBootstrap: process.env.VISUAL_BASELINE_RESET === "true",
  });

  // The job summary is the one destination that works for every event,
  // including a push to main, where there is no PR to comment on.
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${body}\n`);
  }
  console.log(body);

  if (args.dryRun) return;
  if (!hasPrContext) {
    console.log(
      "visual-pr-comment: no pull request context (or no token) — summary printed above only. " +
        "This is the normal path for a push to main.",
    );
    return;
  }

  // `undefined` means the early read failed; try once more and let a second
  // failure reach the catch-all, as it always has.
  if (existing === undefined) existing = await findStickyComment(repo, pr, token);
  if (existing) {
    // An edit is a notification a subscribed session can start a turn on
    // (issue #3644), so a push that changes nothing the comment says leaves it.
    // The job summary above and the step outputs are still written for this run.
    const fingerprint = summaryFingerprint({
      bucket,
      summary,
      snapshotVersion: snapshotVersionFromReport(report),
      note,
      freshBaselineBootstrap: process.env.VISUAL_BASELINE_RESET === "true",
    });
    if (commentIsCurrent(existing.body, fingerprint)) {
      console.log(
        `visual-pr-comment: comment ${existing.id} on ${repo}#${pr} already says this; left alone.`,
      );
      return;
    }
    await api(`/repos/${repo}/issues/comments/${existing.id}`, {
      token,
      method: "PATCH",
      body: { body },
    });
    console.log(`visual-pr-comment: updated comment ${existing.id} on ${repo}#${pr}.`);
    return;
  }
  const created = await api(`/repos/${repo}/issues/${pr}/comments`, {
    token,
    method: "POST",
    body: { body },
  });
  console.log(`visual-pr-comment: posted comment ${created.id} on ${repo}#${pr}.`);
}

main().catch((err) => {
  // Deliberately exit 0. A visual diff must never fail the build, and neither
  // may this reporter's own infrastructure — a fork PR's read-only token, an S3
  // hiccup, a GitHub API blip. Say so loudly in the log and move on.
  console.warn(`visual-pr-comment: could not publish the summary — ${err.message}`);
  console.warn("visual-pr-comment: not failing the build; read the visual-report job log instead.");
});
