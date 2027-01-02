#!/usr/bin/env node
// Publish a trusted, precompressed reg-suit bundle through bounded S3 requests.
// This script is checked out from the immutable reusable-workflow revision. The
// downloaded bundle is data only; no file in it is imported or executed.
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { gunzipSync } from "node:zlib";
import { aborted, MAX_BLOB_BYTES, validateBundle } from "./reg-suit-bundle-validation.mjs";
import {
  existingMatches,
  headObject,
  isConditionalConflict,
  isMissing,
  isPreconditionFailed,
  putCreateOnly,
  putObject,
  send,
} from "./reg-suit-publish-objects.mjs";
import { comparePublicationIds, publicationIdFromEnv } from "./visual-publication-id.mjs";

/** @typedef {typeof import("@aws-sdk/client-s3")} S3 */
/** @typedef {Pick<S3, "HeadObjectCommand" | "GetObjectCommand" | "PutObjectCommand" | "CopyObjectCommand">} Commands */
/** @typedef {{ client: import("@aws-sdk/client-s3").S3Client, commands: Commands, bundle: string, bucket: string | undefined, prNumber?: string }} PublishTarget */
/** @typedef {{ actualKey: string | undefined, snapshotVersion: string | undefined, publicationId: ReturnType<typeof publicationIdFromEnv>, signal?: AbortSignal, requestTimeoutMs?: number }} PublishRun */
/** @typedef {PublishTarget & PublishRun & { onEvent?: (event: string, key: string) => void }} PublishOptions */

const PARALLELISM = 32;
// S3 expires every object 60 days after it was last written (ADR
// 20260826-prune-visual-bucket). A blob that never changes is never re-uploaded,
// so each main publish rewrites the ones it references once they are this old.
const BLOB_REFRESH_MS = 14 * 24 * 60 * 60 * 1000;
async function pool(items, task, signal) {
  let cursor = 0;
  /** @type {unknown[]} */
  const failures = [];
  const stop = new AbortController();
  const poolSignal = AbortSignal.any([signal, stop.signal]);
  const workers = Array.from({ length: Math.min(PARALLELISM, items.length) }, async () => {
    while (failures.length === 0 && cursor < items.length) {
      try {
        aborted(poolSignal);
        const item = items[cursor++];
        await task(item, poolSignal);
      } catch (error) {
        failures.push(error);
        stop.abort(error);
      }
    }
  });
  await Promise.all(workers);
  if (failures.length > 0) throw failures[0];
  aborted(signal);
}

function markerVersion(head) {
  return head?.Metadata?.["diveday-snapshot-version"] ?? "legacy";
}

function markerPublicationId(head) {
  return head?.Metadata?.["diveday-publication-id"];
}

function markerOwnerMatches(head, prNumber) {
  return (head?.Metadata?.["diveday-pr-number"] ?? "None") === (prNumber || "None");
}

async function readMarker({
  client,
  commands,
  bucket,
  actualKey,
  marker,
  prNumber,
  publicationId,
  signal,
  timeoutMs,
}) {
  try {
    const head = await headObject({
      client,
      commands,
      bucket,
      actualKey,
      key: "out.json",
      signal,
      timeoutMs,
    });
    if (!markerOwnerMatches(head, prNumber)) {
      throw new Error(`publisher ownership mismatch at ${actualKey}/out.json`);
    }
    if (comparePublicationIds(markerPublicationId(head), publicationId) > 0) {
      return { state: "superseded", head };
    }
    if (
      markerVersion(head) === marker.snapshotVersion &&
      markerPublicationId(head) === publicationId
    ) {
      return { state: "same-version", head };
    }
    if (!head.ETag) throw new Error(`snapshot marker has no ETag at ${actualKey}/out.json`);
    return { state: "replace", head };
  } catch (error) {
    if (isMissing(error)) return { state: "absent", head: null };
    throw error;
  }
}

async function publishImmutableAsset(args, onEvent) {
  try {
    await putCreateOnly(args);
    onEvent("uploaded", args.entry.key);
    return;
  } catch (error) {
    if (!isPreconditionFailed(error)) throw error;
  }
  const prior = await existingMatches(args);
  if (!prior.matches)
    throw new Error(
      `immutable snapshot provenance mismatch at ${args.actualKey}/${args.entry.key}`,
    );
  onEvent("reused", args.entry.key);
}

/**
 * Content-addressed: the key is the hash of the bytes, so an existing object is
 * the right object. HEAD (a Tier-2 request) decides; only a missing, foreign or
 * about-to-expire blob costs a PUT.
 */
async function publishBlob(args, onEvent) {
  const { client, commands, bucket, entry, signal, timeoutMs } = args;
  /** @type {import("@aws-sdk/client-s3").HeadObjectCommandOutput | null} */
  let head = null;
  try {
    head = await send(
      client,
      new commands.HeadObjectCommand({ Bucket: bucket, Key: entry.key }),
      signal,
      timeoutMs,
    );
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  if (head) {
    const intact =
      head.ContentType === "image/png" &&
      head.Metadata?.["diveday-blob-sha256"] === entry.blobSha256;
    const written = head.LastModified ? new Date(head.LastModified).getTime() : 0;
    if (intact && Date.now() - written < BLOB_REFRESH_MS) {
      onEvent("reused", entry.key);
      return;
    }
    // Rewrite the same bytes: it restarts the bucket's expiry clock, or repairs
    // an object that does not carry this publisher's metadata.
    await putObject({ ...args, prNumber: "", condition: {} });
    onEvent("uploaded", entry.key);
    return;
  }
  try {
    await putCreateOnly({ ...args, prNumber: "" });
    onEvent("uploaded", entry.key);
  } catch (error) {
    // Another publisher wrote the same content address first; the bytes match.
    if (!isPreconditionFailed(error)) throw error;
    onEvent("reused", entry.key);
  }
}

/**
 * A blob the bundle names without carrying. The key is a content address and only this
 * publisher writes a blob (with `diveday-blob-sha256` set after hashing the bytes), so an
 * object that carries that metadata under that key is the right one. A missing or foreign
 * object fails the publish: there are no bytes here to put in its place. One near the
 * bucket's expiry is rewritten in place from itself, which restarts the clock without a
 * transfer.
 */
async function publishBlobRef(args, onEvent) {
  const { client, commands, bucket, entry, signal, timeoutMs } = args;
  let head;
  try {
    head = await send(
      client,
      new commands.HeadObjectCommand({ Bucket: bucket, Key: entry.key }),
      signal,
      timeoutMs,
    );
  } catch (error) {
    if (!isMissing(error)) throw error;
    throw new Error(
      `referenced blob is missing from the bucket: ${entry.key}. The bundle carries no bytes ` +
        "for it, and the prepare job saw it a moment ago, so it was deleted in between: re-run the workflow.",
    );
  }
  if (
    head.ContentType !== "image/png" ||
    head.ContentEncoding !== "gzip" ||
    head.Metadata?.["diveday-blob-sha256"] !== entry.blobSha256
  ) {
    throw new Error(`referenced blob does not carry this publisher's provenance: ${entry.key}`);
  }
  const written = head.LastModified ? new Date(head.LastModified).getTime() : 0;
  if (Date.now() - written < BLOB_REFRESH_MS) {
    onEvent("reused", entry.key);
    return;
  }
  // Refreshing keeps an object alive for another 60 days, so first see that it is the image
  // its address names (anything that could write the bucket could have left something else).
  if (!head.ETag || !(head.ContentLength > 0 && head.ContentLength <= MAX_BLOB_BYTES)) {
    throw new Error(`referenced blob has no ETag or an unexpected size: ${entry.key}`);
  }
  const body = await send(
    client,
    new commands.GetObjectCommand({ Bucket: bucket, Key: entry.key, IfMatch: head.ETag }),
    signal,
    timeoutMs,
  );
  const chunks = [];
  let received = 0;
  for await (const chunk of body.Body) {
    received += chunk.length;
    if (received > MAX_BLOB_BYTES) throw new Error(`referenced blob is too large: ${entry.key}`);
    chunks.push(chunk);
  }
  let png;
  try {
    png = gunzipSync(Buffer.concat(chunks), { maxOutputLength: MAX_BLOB_BYTES });
  } catch {
    throw new Error(`referenced blob is not a bounded gzip image: ${entry.key}`);
  }
  if (createHash("sha256").update(png).digest("hex") !== entry.blobSha256) {
    throw new Error(`referenced blob does not match its content address: ${entry.key}`);
  }
  await send(
    client,
    new commands.CopyObjectCommand({
      Bucket: bucket,
      Key: entry.key,
      CopySource: `${bucket}/${entry.key}`,
      CopySourceIfMatch: head.ETag,
      MetadataDirective: "REPLACE",
      ContentType: head.ContentType,
      ContentEncoding: head.ContentEncoding,
      Metadata: head.Metadata,
    }),
    signal,
    timeoutMs,
  );
  onEvent("uploaded", entry.key);
}

async function verifyBundle({
  client,
  commands,
  bucket,
  actualKey,
  entries,
  prNumber,
  signal,
  timeoutMs,
  onEvent,
}) {
  await pool(
    entries,
    async (entry, poolSignal) => {
      if (entry.kind === "blob" || entry.kind === "blob-ref") {
        const head = await headObject({
          client,
          commands,
          bucket,
          actualKey,
          key: entry.key,
          signal: poolSignal,
          timeoutMs,
        });
        if (head.Metadata?.["diveday-blob-sha256"] !== entry.blobSha256) {
          throw new Error(`blob provenance mismatch at ${entry.key}`);
        }
        onEvent("verified", entry.key);
        return;
      }
      const prior = await existingMatches({
        client,
        commands,
        bucket,
        actualKey,
        entry,
        prNumber,
        signal: poolSignal,
        timeoutMs,
      });
      if (!prior.matches)
        throw new Error(`snapshot provenance mismatch at ${actualKey}/${entry.key}`);
      onEvent("verified", entry.key);
    },
    signal,
  );
}

async function publishMarker({
  client,
  commands,
  bucket,
  actualKey,
  marker,
  prNumber,
  publicationId,
  signal,
  timeoutMs,
  entries,
  onEvent,
}) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const markerState = await readMarker({
      client,
      commands,
      bucket,
      actualKey,
      marker,
      prNumber,
      publicationId,
      signal,
      timeoutMs,
    });
    if (markerState.state === "superseded") return "superseded";
    if (markerState.state === "same-version") {
      await verifyBundle({
        client,
        commands,
        bucket,
        actualKey,
        entries,
        prNumber,
        signal,
        timeoutMs,
        onEvent,
      });
      return "provenance-verified";
    }

    const condition =
      markerState.state === "absent" ? { IfNoneMatch: "*" } : { IfMatch: markerState.head.ETag };
    const args = {
      client,
      commands,
      bucket,
      actualKey,
      entry: marker,
      prNumber,
      signal,
      timeoutMs,
      condition,
    };
    try {
      if (markerState.state === "absent") await putCreateOnly(args);
      else await putObject(args);
      onEvent("marker-published", marker.key);
      return markerState.state === "absent" ? "published" : "replaced";
    } catch (error) {
      if (!isPreconditionFailed(error) && !isConditionalConflict(error)) throw error;
    }
  }
  throw new Error(`snapshot marker kept changing during publication at ${actualKey}/out.json`);
}

/** @param {PublishOptions} options */
export async function publishBundle({
  client,
  commands,
  bundle,
  actualKey,
  snapshotVersion,
  publicationId,
  bucket,
  prNumber = "",
  signal = new AbortController().signal,
  onEvent = () => {},
  requestTimeoutMs = 60_000,
}) {
  const { entries, marker, assets } = await validateBundle({
    bundle,
    actualKey,
    snapshotVersion,
    publicationId,
    bucket,
    prNumber,
    signal,
    onEvent,
  });
  const markerState = await readMarker({
    client,
    commands,
    bucket,
    actualKey,
    marker,
    prNumber,
    publicationId,
    signal,
    timeoutMs: requestTimeoutMs,
  });

  if (markerState.state === "same-version") {
    await verifyBundle({
      client,
      commands,
      bucket,
      actualKey,
      entries,
      prNumber,
      signal,
      timeoutMs: requestTimeoutMs,
      onEvent,
    });
    return { status: "provenance-verified", count: entries.length };
  }
  if (markerState.state === "superseded") {
    return { status: "superseded", count: 0 };
  }

  await pool(
    assets,
    async (entry, poolSignal) => {
      const args = {
        client,
        commands,
        bucket,
        actualKey,
        entry,
        prNumber,
        signal: poolSignal,
        timeoutMs: requestTimeoutMs,
      };
      if (entry.kind === "blob") await publishBlob(args, onEvent);
      else if (entry.kind === "blob-ref") await publishBlobRef(args, onEvent);
      else await publishImmutableAsset(args, onEvent);
    },
    signal,
  );
  const markerResult = await publishMarker({
    client,
    commands,
    bucket,
    actualKey,
    marker,
    prNumber,
    publicationId,
    signal,
    timeoutMs: requestTimeoutMs,
    entries,
    onEvent,
  });
  return { status: markerResult, count: entries.length };
}

async function main() {
  const bundle = path.resolve(process.env.VISUAL_PUBLISH_BUNDLE ?? "reg-suit-publish-bundle");
  const actualKey = process.env.REG_ACTUAL_KEY;
  const snapshotVersion = process.env.SNAPSHOT_VERSION;
  const publicationId = publicationIdFromEnv();
  const bucket = process.env.REG_SUIT_S3_BUCKET_NAME;
  const region = process.env.REG_SUIT_AWS_REGION;
  const prNumber = process.env.PR_NUMBER ?? "";
  if (!region) throw new Error("missing AWS region");
  const { S3Client, HeadObjectCommand, GetObjectCommand, PutObjectCommand, CopyObjectCommand } =
    await import("@aws-sdk/client-s3");
  const client = new S3Client({ region, maxAttempts: 3 });
  const controller = new AbortController();
  const abort = (signal) => controller.abort(new Error(`publisher interrupted by ${signal}`));
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    const result = await publishBundle({
      client,
      commands: { HeadObjectCommand, GetObjectCommand, PutObjectCommand, CopyObjectCommand },
      bundle,
      actualKey,
      snapshotVersion,
      publicationId,
      bucket,
      prNumber,
      signal: controller.signal,
      onEvent: (event, key) => {
        if (event === "uploaded" || event === "marker-published") console.log(`Published ${key}`);
      },
    });
    console.log(
      `${result.status}: ${result.count} objects for ${actualKey} version ${snapshotVersion}`,
    );
  } finally {
    process.removeListener("SIGINT", abort);
    process.removeListener("SIGTERM", abort);
    client.destroy();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`reg-suit-publish-bundle: ${error.message}`);
    process.exitCode = 1;
  });
}
