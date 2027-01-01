// Shared plumbing for the two consumers of a published reg-suit `out.json`:
// `pnpm visual:report` (scripts/visual-report.mjs — the local, agent-facing
// fetcher) and the CI PR comment (scripts/visual-pr-comment.mjs). Both need the
// same three things: the S3 fetch with its gzip quirk, one honest reading of
// what the report actually says, and one wording of it.
//
// Keep this file free of package dependencies: CI invokes it with bare `node`,
// deliberately, so it still reports when `pnpm install` or `reg-suit run` fails.
//
// See ADR 20260729-reg-suit-visual-regression and
// 20260802-visual-diff-pr-comment.

import { createHash } from "node:crypto";
import https from "node:https";
import { gunzipSync } from "node:zlib";
import { comparePublicationIds, isPublicationId } from "./visual-publication-id.mjs";

/** @typedef {{ ok: true, body: Buffer, url: string } | { ok: false, status: number, url: string }} BucketRead */
/** @typedef {{ fetchImpl?: ((url: string) => Promise<ObjectResponse>) | null, requestImpl?: typeof https.get, timeoutMs?: number, maxBytes?: number, maxDecompressedBytes?: number }} FetchOptions */
/** @typedef {{ width: number, height: number }} Size */
/** @typedef {{ expected?: Size | null, actual?: Size | null }} Sizes */
/** @typedef {{ ok: boolean, status: number, bodyBuffer?: Buffer, arrayBuffer?: () => Promise<ArrayBuffer>, location?: string }} ObjectResponse */

export const DEFAULT_BUCKET = "diveday-vrt";
export const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);
export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const DEFAULT_BUCKET_TIMEOUT_MS = 30_000;
// Keep aligned with the repository's roughly 100 MB publisher file limits.
const DEFAULT_BUCKET_MAX_BYTES = 101_000_000;
const DEFAULT_BUCKET_MAX_DECOMPRESSED_BYTES = 101_000_000;
const MAX_BUCKET_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * A PNG's dimensions, read out of its IHDR chunk, or `null` if the bytes are
 * not a PNG we can measure.
 *
 * Hand-rolled rather than a library: this file is built on node builtins on
 * purpose (see the header), and pngjs/pixelmatch are reg-cli's transitive
 * dependencies rather than ours — depending on one directly would need an ADR
 * and would break the bare-`node` invocation CI uses when `pnpm install` is
 * itself the thing that failed.
 *
 * Never throws. This script's entire job is to report when something upstream
 * has already gone wrong, so a truncated or half-written file has to degrade to
 * "unreadable" rather than take the report down with it.
 */
export function readPngSize(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24) return null;
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height) return null;
  return { width, height };
}

/**
 * One `- geometry:` line for an item, from its expected and actual sizes.
 *
 * The height delta is the point. A full-page capture that grew by the same
 * number of pixels as a sibling pull request's capture of the same surface is
 * the stale baseline moving underneath both; one that grew by a different
 * amount is this branch's own change. A name list cannot tell those apart, and
 * on PR #1484 that cost sixteen captures carrying the feature's own 121px block
 * being filed as somebody else's noise.
 *
 * Every branch says something. An omitted line reads as "nothing to report",
 * which is the failure this is here to prevent.
 * @param {Sizes} sizes
 */
export function geometryLine({ expected, actual }) {
  const size = (s) => `${s.width}x${s.height}`;
  if (expected && actual) {
    if (expected.height === actual.height && expected.width === actual.width) {
      return `- geometry: ${size(actual)} unchanged`;
    }
    if (expected.height === actual.height) {
      return `- geometry: expected ${size(expected)} -> actual ${size(actual)} (same height)`;
    }
    const delta = actual.height - expected.height;
    return `- geometry: expected ${size(expected)} -> actual ${size(actual)} (${delta > 0 ? "+" : ""}${delta})`;
  }
  // One side only: a new or deleted item by design, or a download that failed.
  if (actual) return `- geometry: actual ${size(actual)} (no expected image on disk)`;
  if (expected) return `- geometry: expected ${size(expected)} (no actual image on disk)`;
  return "- geometry: unavailable (no images on disk)";
}

/**
 * The markdown block for one item: its heading, one line per downloaded image,
 * then its geometry. `files` arrives already relativized so this stays free of
 * `process.cwd()` and therefore testable.
 * @param {{ name: string, kind: string, files?: Record<string, string>, sizes?: Sizes }} item
 */
export function itemRows({ name, kind, files = {}, sizes = {} }) {
  const rows = [`## ${name} (${kind})`];
  for (const [dirKind, file] of Object.entries(files)) rows.push(`- ${dirKind}: ${file}`);
  const hasFile = Object.keys(files).length > 0;
  const unreadable = hasFile && !sizes.expected && !sizes.actual;
  rows.push(unreadable ? "- geometry: unreadable PNG" : geometryLine(sizes));
  rows.push("");
  return rows;
}

/**
 * The one line at the top that says whether geometry moved at all, over the
 * changed items only.
 *
 * At the top rather than after 101 sections: a reader meets the counts there,
 * and "76 of 101 moved" is the tell that the baseline is stale — which is the
 * thing worth knowing before opening a single image. `null` when there is
 * nothing changed to count, so the caller can omit the line entirely.
 */
export function geometrySummaryLine(items) {
  const changed = items.filter((item) => item.kind === "changed");
  if (changed.length === 0) return null;
  let moved = 0;
  let unmeasured = 0;
  for (const { sizes = {} } of changed) {
    if (!sizes.expected || !sizes.actual) unmeasured++;
    else if (sizes.expected.height !== sizes.actual.height) moved++;
  }
  const measured = changed.length - unmeasured;
  // Never a silent cap (AGENTS.md): if some pair could not be measured, the
  // denominator has to say so rather than quietly shrinking.
  return (
    `Geometry moved on ${moved} of ${measured} changed capture(s).` +
    (unmeasured ? ` · ${unmeasured} could not be measured` : "")
  );
}

// Marks the CI comment so a later run can find and edit it instead of posting a
// second one. Never change this string: a comment posted under an older marker
// becomes unfindable, and the thread starts growing one comment per push.
export const COMMENT_MARKER = "<!-- diveday:visual-summary -->";

// The commit a comment reported on, machine-readable, so the next run can find
// the previous head and compare *sets* rather than counts (issue #1928). The
// prose carries the sha too, but parsing prose is how a delta quietly breaks.
// A comment without this line (every one posted before it existed) reads as
// "no previous head", exactly like a branch's first report.
export const COMMIT_MARKER_PATTERN = /<!-- diveday:visual-commit: ([0-9a-f]{7,40}) -->/;

export function commitMarker(commit) {
  return `<!-- diveday:visual-commit: ${commit} -->`;
}

/** The commit a previous summary comment reported on, or `null`. */
export function previousCommitFromComment(body) {
  if (typeof body !== "string") return null;
  return COMMIT_MARKER_PATTERN.exec(body)?.[1] ?? null;
}

// What the comment *says*, machine-readable, so a push that leaves it unchanged
// does not edit the comment (issue #3644). Every edit of a sticky comment is a
// notification a subscribed session can start a turn on, and most pushes to a
// reviewed PR move nothing a reviewer reads. The fingerprint covers the verdict,
// the counts, every name (not the ten the comment lists), the warnings, the note
// and the report location, and deliberately not the commit: the commit is what
// changes on every push. A comment posted before this marker existed has no
// fingerprint, so it is rewritten once.
export const FINGERPRINT_MARKER_PATTERN = /<!-- diveday:visual-state: ([0-9a-f]{64}) -->/;

/** @param {{ bucket: string, summary: Record<string, unknown>, snapshotVersion?: string | null, note?: string, freshBaselineBootstrap?: boolean }} comment */
export function summaryFingerprint({
  bucket,
  summary,
  snapshotVersion = null,
  note = "",
  freshBaselineBootstrap = false,
}) {
  const state = {
    bucket,
    summary,
    snapshotVersion,
    note,
    freshBaselineBootstrap: freshBaselineBootstrap === true && summary.verdict === "no-baseline",
  };
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

export function fingerprintMarker(fingerprint) {
  return `<!-- diveday:visual-state: ${fingerprint} -->`;
}

/** The fingerprint a previous summary comment carried, or `null`. */
export function fingerprintFromComment(body) {
  if (typeof body !== "string") return null;
  return FINGERPRINT_MARKER_PATTERN.exec(body)?.[1] ?? null;
}

/**
 * Whether the existing comment already says what this run would say. True only
 * for a comment that carries a fingerprint equal to this run's: absent, older or
 * different all rewrite. Names are compared, not pixels (the report carries no
 * pixel identity), so the comment's footer says which commit it was written at
 * and where to read the head's own pixels.
 */
export function commentIsCurrent(existingBody, fingerprint) {
  return fingerprintFromComment(existingBody) === fingerprint;
}

// How many item names one category may list before the comment truncates.
// AGENTS.md forbids a silent cap, so `formatPrComment` always states how many
// it dropped.
export const ITEM_LIST_LIMIT = 10;

export function objectUrl(bucket, key) {
  return `https://${bucket}.s3.amazonaws.com/${key}`;
}

/**
 * @param {string} bucket
 * @param {string} commit
 * @param {string | null} [snapshotVersion]
 */
export function hostedReportUrl(bucket, commit, snapshotVersion = null) {
  const reportPath = snapshotVersion ? `snapshots/${snapshotVersion}/index.html` : "index.html";
  return objectUrl(bucket, `${commit}/${reportPath}`);
}

const BLOB_HASH = /^[0-9a-f]{64}$/u;

/**
 * Where one `actual` image lives. A main snapshot stores each image once under
 * its content hash (`blobs/<sha256>.png`) and names it in the report's
 * `actualBlobs` map instead of copying it into `<commit>/actual/`; a pull
 * request snapshot and every older one keep the image in its own directory.
 */
export function actualObjectKey(commit, report, name) {
  const blobs = report?.actualBlobs;
  if (blobs && typeof blobs === "object" && Object.hasOwn(blobs, name)) {
    const hash = blobs[name];
    if (typeof hash !== "string" || !BLOB_HASH.test(hash)) {
      throw new Error(`report names an invalid image hash for ${name}`);
    }
    return `blobs/${hash}.png`;
  }
  return `${commit}/${report.actualDir}/${name}`;
}

/** Snapshot version encoded in a reg-suit report's image directories. */
export function snapshotVersionFromReport(report) {
  const match = /^snapshots\/([0-9a-f]{64})\/actual$/u.exec(report?.actualDir ?? "");
  if (!match) return null;
  const [, version] = match;
  return report.expectedDir === `snapshots/${version}/expected` &&
    report.diffDir === `snapshots/${version}/diff`
    ? version
    : null;
}

/** Whether a root report belongs to this workflow attempt or a newer one. */
export function publicationReportStatus(report, expectedPublicationId) {
  if (!report || !isPublicationId(expectedPublicationId) || !snapshotVersionFromReport(report)) {
    return "unpublished";
  }
  const order = comparePublicationIds(report.publicationId, expectedPublicationId);
  if (order > 0) return "superseded";
  return report.publicationId === expectedPublicationId ? "current" : "unpublished";
}

// Node's global fetch has intermittently crashed in Undici's HTTP parser while
// S3 closed a response stream. Use node:https for the bounded CI read instead;
// it returns stored gzip bytes, while injected fetch clients may already decode
// them. Trust the magic number, not the Content-Encoding header.
/** @returns {Promise<ObjectResponse>} */
function requestHttpsObject(url, { requestImpl = https.get, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(
      () => request?.destroy(new Error(`S3 object request timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );

    try {
      request = requestImpl(url, (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers?.location;
        if (REDIRECT_STATUSES.has(status) && typeof location === "string") {
          response.on("error", (error) => finish(error));
          response.on("end", () => finish(null, { ok: false, status, location }));
          response.resume?.();
          return;
        }
        if (status < 200 || status >= 300) {
          response.on("error", (error) => finish(error));
          response.on("end", () => finish(null, { ok: false, status }));
          response.resume?.();
          return;
        }

        const chunks = [];
        let totalBytes = 0;
        response.on("data", (chunk) => {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += bytes.length;
          if (totalBytes > maxBytes) {
            const error = new Error(`S3 object exceeded the ${maxBytes}-byte limit`);
            finish(error);
            response.destroy?.();
            return;
          }
          chunks.push(bytes);
        });
        response.on("error", (error) => finish(error));
        response.on("end", () => {
          finish(null, { ok: true, status, bodyBuffer: Buffer.concat(chunks) });
        });
      });
      request.on("error", (error) => finish(error));
    } catch (error) {
      finish(error);
    }
  });
}

async function requestS3Object(url, { bucket, requestImpl, timeoutMs, maxBytes, redirects = 0 }) {
  const response = await requestHttpsObject(url, {
    requestImpl,
    timeoutMs,
    maxBytes,
  });
  if (!response.location) return response;
  if (redirects >= MAX_BUCKET_REDIRECTS) {
    throw new Error("S3 object exceeded the redirect limit");
  }

  const target = new URL(response.location, url);
  const bucketHost = `${bucket}.s3.amazonaws.com`;
  const regionalBucketHost =
    target.hostname.startsWith(`${bucket}.s3.`) && target.hostname.endsWith(".amazonaws.com");
  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    target.port ||
    (target.hostname !== bucketHost && !regionalBucketHost)
  ) {
    throw new Error("S3 object redirected outside its bucket host");
  }
  return requestS3Object(target.href, {
    bucket,
    requestImpl,
    timeoutMs,
    maxBytes,
    redirects: redirects + 1,
  });
}

/**
 * @param {string} bucket
 * @param {string} key
 * @param {FetchOptions} [options]
 * @returns {Promise<BucketRead>}
 */
export async function fetchFromBucket(
  bucket,
  key,
  {
    fetchImpl = null,
    requestImpl = https.get,
    timeoutMs = DEFAULT_BUCKET_TIMEOUT_MS,
    maxBytes = DEFAULT_BUCKET_MAX_BYTES,
    maxDecompressedBytes = DEFAULT_BUCKET_MAX_DECOMPRESSED_BYTES,
  } = {},
) {
  const url = objectUrl(bucket, key);
  const res = fetchImpl
    ? await fetchImpl(url)
    : await requestS3Object(url, { bucket, requestImpl, timeoutMs, maxBytes });
  if (!res.ok) {
    return { ok: false, status: res.status, url };
  }
  const read = res.bodyBuffer ?? (await res.arrayBuffer?.());
  if (!read) throw new Error(`S3 object has no body: ${url}`);
  const buf = Buffer.isBuffer(read) ? read : Buffer.from(read);
  let body = buf;
  if (buf.subarray(0, 2).equals(GZIP_MAGIC)) {
    try {
      body = gunzipSync(buf, { maxOutputLength: maxDecompressedBytes });
    } catch (error) {
      if (error?.code === "ERR_BUFFER_TOO_LARGE") {
        throw new Error(`S3 object exceeded the ${maxDecompressedBytes}-byte decompressed limit`, {
          cause: error,
        });
      }
      throw error;
    }
  }
  return { ok: true, body, url };
}

function names(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

/**
 * Reads an `out.json` payload into the one thing a reviewer actually needs to
 * know: was anything compared, and did it move?
 *
 * The distinction matters because reg-suit's headline number lies in a specific
 * documented way. When baseline resolution fails — detached HEAD, a shallow
 * clone, a push whose parent snapshot was never published — every screenshot is
 * reported as *new* rather than diffed, so `failedItems.length` comes back a
 * reassuring **zero** while nothing was compared at all (ADR
 * 20260729-reg-suit-visual-regression). `expectedItems` is the tell: it is the
 * set of baseline images reg-suit actually downloaded, and it is empty exactly
 * when there was no baseline to compare against.
 *
 * Pass `null` for a report that could not be fetched at all.
 */
export function summarizeReport(report) {
  if (!report) {
    return {
      verdict: "no-report",
      changed: [],
      added: [],
      deleted: [],
      passedCount: 0,
      baselineCount: 0,
      capturedCount: 0,
      comparedCount: 0,
      changedCount: 0,
      warnings: [],
    };
  }

  const changed = names(report.failedItems);
  const added = names(report.newItems);
  const deleted = names(report.deletedItems);
  const passed = names(report.passedItems);
  const actual = names(report.actualItems);
  // `expectedItems` is what reg-suit publishes today. Reconstruct it from the
  // comparison outcome for any payload that omits it — every item that was
  // compared, in either direction, had a baseline image by definition.
  const baseline = report.expectedItems
    ? names(report.expectedItems)
    : [...passed, ...changed, ...deleted];

  const comparedCount = passed.length + changed.length + deleted.length;
  const changedCount = changed.length + added.length + deleted.length;
  // A pull request report lists only the captures it uploaded (`partialActual`),
  // so count the compared outcome too.
  const capturedCount = Math.max(actual.length, passed.length + changed.length + added.length);

  let verdict;
  if (capturedCount === 0 && comparedCount === 0) verdict = "nothing-captured";
  else if (baseline.length === 0) verdict = "no-baseline";
  else if (changedCount > 0) verdict = "changes";
  else verdict = "clean";

  const warnings = [];
  if (verdict !== "no-baseline" && added.length > 0) {
    warnings.push(
      `${added.length} captured surface(s) had no baseline image and were **not compared** — ` +
        "expected for a newly added capture, but a large number here means the baseline resolved " +
        "only partially.",
    );
  }
  if (deleted.length > 0) {
    warnings.push(
      `${deleted.length} baseline surface(s) were **not captured** this run — expected if a ` +
        "capture was removed on purpose, otherwise a capture shard failed and its screenshots " +
        "never reached the merge.",
    );
  }

  return {
    verdict,
    changed,
    added,
    deleted,
    passedCount: passed.length,
    baselineCount: baseline.length,
    capturedCount,
    comparedCount,
    changedCount,
    warnings,
  };
}

/** The one-line counts summary `pnpm visual:report` has always printed. */
export function countsLine(summary) {
  return (
    `Changed: ${summary.changed.length} · New: ${summary.added.length} · ` +
    `Deleted: ${summary.deleted.length} · Passed: ${summary.passedCount}`
  );
}

/**
 * A plain-words headline for a summary. Every branch says explicitly whether
 * anything was compared, so "compared and found no differences" can never be
 * mistaken for "never compared anything".
 */
/**
 * The three verdicts that mean **nothing was compared**, as opposed to nothing
 * having moved. Named once, here, because two consumers now act on the same
 * fact: the sticky comment says it in words, and `visual-report`'s final gate
 * step turns it into a red check (issue #1137). A skipped job reports as a
 * *passing* check on a pull request, so for a long time the comment below was
 * the only thing standing between a reviewer and a false green.
 *
 * `clean` and `changes` are the two verdicts where a comparison actually
 * happened. Everything else is blind.
 */
export const BLIND_VERDICTS = ["no-report", "nothing-captured", "no-baseline"];

/** Did this run compare anything at all? `false` is never a clean run. */
export function comparedAnything(summary) {
  return !BLIND_VERDICTS.includes(summary.verdict);
}

export function verdictHeadline(summary) {
  switch (summary.verdict) {
    case "no-report":
      return "Visual regression — no report was published";
    case "nothing-captured":
      return "Visual regression — no screenshots were captured";
    case "no-baseline":
      return "Visual regression — NOTHING WAS COMPARED";
    case "changes":
      // All three categories in the headline, deliberately. A surface that
      // appeared or vanished is as much a pixel change as one that moved, and
      // reg-suit's own "N differences" wording counts only the failed ones.
      return (
        `Visual regression — ${summary.changed.length} changed, ` +
        `${summary.added.length} new, ${summary.deleted.length} deleted`
      );
    default:
      return `Visual regression — no differences across ${summary.comparedCount} compared surface(s)`;
  }
}

function verdictBody(summary, { commit, bucket, freshBaselineBootstrap }) {
  switch (summary.verdict) {
    case "no-report":
      return [
        `reg-suit published no \`out.json\` for \`${commit}\`, so **nothing was compared and`,
        "nothing is known** about this commit's pixels. This is not a clean run.",
        "",
        "Usual causes: the compare step failed or never ran, the four `REG_SUIT_*` secrets are",
        "absent (every fork PR, by design — GitHub withholds secrets from fork workflows), or",
        `the bucket published to is not \`${bucket}\`. Read the \`visual-report\` job log.`,
      ].join("\n");
    case "nothing-captured":
      return [
        "reg-suit ran but saw **no screenshots at all** — neither captured nor baseline. The",
        "capture shards produced nothing, or their artifacts never reached the merge step.",
        "Nothing was compared; this is not a clean run.",
      ].join("\n");
    case "no-baseline":
      if (freshBaselineBootstrap) {
        return [
          "The trusted publisher deliberately created a fresh versioned baseline for this run.",
          `reg-suit downloaded **0 baseline images**, so all ${summary.capturedCount} captured`,
          "surface(s) were reported as *new* rather than diffed. **Pixel parity is unknown:** no",
          "pixel on this commit was compared against an earlier baseline. This passing result only",
          "records the approved bootstrap; review the screenshots and use the next run for parity.",
        ].join("\n");
      }
      return [
        `reg-suit downloaded **0 baseline images**, so all ${summary.capturedCount} captured`,
        "surface(s) were reported as *new* rather than diffed. **No pixel on this commit was",
        'compared against anything.** Read this as "unknown", never as "no visual changes" — the',
        "zero in the Changed column below is an artifact of the missing baseline, not evidence.",
        "",
        "Documented causes (ADR 20260729-reg-suit-visual-regression): a commit whose baseline was",
        "never published to S3 — a push whose parent run failed its captures, a stacked layer whose",
        "layer below has not finished publishing (the `visual-report` job waits up to 20 minutes and",
        "then warns), or the first run against a new bucket. The job log will say",
        "`Failed to detect the previous snapshot key` when no key could be resolved at all.",
      ].join("\n");
    case "changes":
      return [
        `reg-suit compared **${summary.comparedCount}** surface(s) against the baseline for this`,
        `commit's parent and found **${summary.changedCount}** that differ. Every one needs an`,
        "explanation in this PR before merge — merging is what makes them the next baseline.",
      ].join("\n");
    default:
      return [
        `reg-suit compared **${summary.comparedCount}** surface(s) against the baseline for this`,
        "commit's parent and found no differences. A baseline did resolve, so this is a real",
        "comparison rather than an empty one.",
      ].join("\n");
  }
}

function itemSection(title, items, limit) {
  if (items.length === 0) return [];
  const sorted = [...items].sort();
  const shown = sorted.slice(0, limit);
  const lines = [`**${title}** (${items.length})`, ""];
  for (const name of shown) lines.push(`- \`${name}\``);
  if (sorted.length > shown.length) {
    lines.push(
      `- …and **${sorted.length - shown.length}** more not listed here — the full report linked below has all ${sorted.length}.`,
    );
  }
  lines.push("");
  return lines;
}

/** Every surface that moved in one run: changed, new or deleted. */
function movedSet(summary) {
  return new Set([...summary.changed, ...summary.added, ...summary.deleted]);
}

/**
 * The set difference between this head's moved surfaces and the previous
 * head's, or `null` when there is nothing honest to compare (issue #1928).
 *
 * Counts invite arithmetic: on #1922 "165 changed" became "164 changed" while
 * four surfaces left and three entered, one of them a nondeterministic capture
 * that would have become the next baseline. Only names catch that, and only the
 * *whole* sets do: the previous comment lists ten names per category, so the
 * previous set comes from that commit's `out.json`, never from the comment.
 *
 * `null` — no section — for: no previous head; the same commit again (a
 * re-run); a previous report that could not be read; and either run having
 * compared nothing, where "left the changed set" would read as surfaces that
 * stopped moving when nothing was looked at.
 */
export function changedSetDelta({ commit, summary, previousCommit, previousSummary }) {
  if (!previousCommit || !previousSummary) return null;
  if (previousCommit === commit) return null;
  if (!comparedAnything(summary) || !comparedAnything(previousSummary)) return null;
  const now = movedSet(summary);
  const before = movedSet(previousSummary);
  return {
    previousCommit,
    entered: [...now].filter((name) => !before.has(name)).sort(),
    left: [...before].filter((name) => !now.has(name)).sort(),
  };
}

function deltaSection(delta, limit) {
  if (!delta) return [];
  const since = `\`${delta.previousCommit.slice(0, 7)}\``;
  if (delta.entered.length === 0 && delta.left.length === 0) {
    return [`**Since ${since}:** the same surfaces moved; none entered or left the set.`, ""];
  }
  return [
    `**Since ${since}**, the last head this comment reported on: compare these names, not the counts.`,
    "",
    ...itemSection(
      "Entered the changed set (changed, new or deleted now, not then)",
      delta.entered,
      limit,
    ),
    ...itemSection("Left the changed set (moved then, not now)", delta.left, limit),
  ];
}

/**
 * Renders the sticky PR comment without throwing or blocking directly. Changed
 * pixels need human review; unapproved blind runs fail in the workflow, while
 * an approved full-baseline bootstrap passes with parity marked unknown
 * (ADR 20260802-visual-diff-pr-comment).
 * @param {{ commit: string, bucket: string, summary: ReturnType<typeof summarizeReport>, snapshotVersion?: string | null, note?: string, delta?: { previousCommit: string, entered: string[], left: string[] } | null, limit?: number, freshBaselineBootstrap?: boolean }} comment
 */
export function formatPrComment({
  commit,
  bucket,
  summary,
  snapshotVersion = null,
  note = "",
  delta = null,
  limit = ITEM_LIST_LIMIT,
  freshBaselineBootstrap = false,
}) {
  const approvedFreshBaselineBootstrap =
    freshBaselineBootstrap === true && summary.verdict === "no-baseline";
  const short = commit.slice(0, 7);
  const lines = [
    COMMENT_MARKER,
    commitMarker(commit),
    fingerprintMarker(
      summaryFingerprint({
        bucket,
        summary,
        snapshotVersion,
        note,
        freshBaselineBootstrap,
      }),
    ),
    `### ${verdictHeadline(summary)}`,
    "",
    verdictBody(summary, {
      commit,
      bucket,
      freshBaselineBootstrap: approvedFreshBaselineBootstrap,
    }),
    "",
    // Above the table, so the set comparison is read before the totals.
    ...deltaSection(delta, limit),
  ];

  if (summary.verdict !== "no-report") {
    lines.push(
      "| Changed | New (no baseline) | Deleted (not captured) | Passed | Baseline images |",
      "| ---: | ---: | ---: | ---: | ---: |",
      `| ${summary.changed.length} | ${summary.added.length} | ${summary.deleted.length} | ` +
        `${summary.passedCount} | ${summary.baselineCount} |`,
      "",
    );
  }

  for (const warning of summary.warnings) lines.push(`> [!WARNING]`, `> ${warning}`, "");

  // The baseline was not the commit the graph named. Said here, beside the
  // counts it qualifies, so a reviewer reading "3 changed" knows some of those
  // three may be main's own movement between the two commits.
  if (note) lines.push("> [!NOTE]", `> ${note}`, "");

  lines.push(...itemSection("Changed", summary.changed, limit));
  lines.push(...itemSection("Deleted (in the baseline, not captured)", summary.deleted, limit));
  lines.push(...itemSection("New (captured, no baseline)", summary.added, limit));

  // Nothing was published for a `no-report` run, so both of these would 404 —
  // the job log is the only thing to read.
  if (summary.verdict !== "no-report") {
    lines.push(
      "**Look at the pixels**",
      "",
      `- Agents: \`pnpm visual:report --commit ${commit}\` — writes \`.reg-report/${short}…/REPORT.md\` plus the expected/actual/diff PNGs, readable without a browser.`,
      `- Humans: [hosted reg-suit report](${hostedReportUrl(bucket, commit, snapshotVersion)}) — a client-rendered SPA, so it needs a browser.`,
      "",
    );
  }

  // The check and this comment must say the same thing. A *diff* is the
  // reviewer's to account for and never blocks; a run that compared *nothing*
  // is a red check as of issue #1137, because a skipped or blind job used to
  // report as passing and this paragraph was the only thing arguing otherwise.
  lines.push(
    ...(comparedAnything(summary) || approvedFreshBaselineBootstrap
      ? [
          ...(approvedFreshBaselineBootstrap
            ? [
                "This approved bootstrap passes with pixel parity unknown. Review the captured",
                "screenshots; the next visual run will compare against this fresh baseline.",
              ]
            : [
                "A visual difference never fails the build. Accounting for every changed pixel is the",
                "reviewer's job (AGENTS.md), and merging an explained change is what makes it the next",
                "baseline.",
              ]),
        ]
      : [
          "**This fails the `visual-report` check.** Nothing was compared, so nothing is known — a",
          "green check here would say the opposite. Fix the run (usually: re-run the failed capture",
          "shard) rather than merging on a count that compared nothing. Fork pull requests are",
          "exempt, since GitHub withholds the publishing secrets from them by design.",
        ]),
    "",
    `<sub>Written at commit \`${short}\` · posted by the \`visual-report\` CI job, edited in place only when the ` +
      `verdict, the counts or the surface names change, so a later push that moved nothing leaves it ` +
      `as it is: run \`pnpm visual:report --commit <head>\` for that head's own pixels. ` +
      "The `reg` commit status and the reg-suit[bot] comment come from reg-suit's own GitHub App and " +
      "carry counts only; this comment adds the item names and checks that a baseline actually " +
      "resolved.</sub>",
  );

  return lines.join("\n");
}
