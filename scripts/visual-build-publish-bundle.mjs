#!/usr/bin/env node
// Create a fixed, precompressed file bundle for the OIDC-only S3 publisher.
// Inputs are reg-suit output from trusted main code; this helper never decodes
// images.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";

import { hashScreenshots, readPlan } from "./visual-baseline-plan.mjs";
import { isPublicationId, publicationIdFromEnv } from "./visual-publication-id.mjs";
import { readCaptureManifest } from "./visual-publish-artifacts.mjs";
import { DEFAULT_BUCKET } from "./visual-report-lib.mjs";

const MAX_FILES = 10_000;
const MAX_FILE_BYTES = 100_000_000;
const MAX_TOTAL_BYTES = 8_000_000_000;
const SAFE_PATH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,259}$/u;
const CONTENT_TYPES = new Map([
  [".css", "text/css"],
  [".gif", "image/gif"],
  [".html", "text/html"],
  [".ico", "image/x-icon"],
  [".js", "application/javascript"],
  [".json", "application/json"],
  [".map", "application/json"],
  [".otf", "font/otf"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".text", "text/plain"],
  [".ttf", "font/ttf"],
  [".txt", "text/plain"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

function requireDirectory(directory, label) {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory`);
  }
}

function safeRelativePath(relativePath) {
  return (
    SAFE_PATH.test(relativePath) &&
    !relativePath.includes("\\") &&
    relativePath.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function collectFiles(root, directory = root, collected = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    const stat = lstatSync(absolute);
    if (entry.isSymbolicLink() || stat.isSymbolicLink()) {
      throw new Error("reg-suit output contains a symlink");
    }
    if (entry.isDirectory() && stat.isDirectory()) {
      collectFiles(root, absolute, collected);
      continue;
    }
    if (!entry.isFile() || !stat.isFile())
      throw new Error("reg-suit output contains a non-file entry");
    if (!safeRelativePath(relative)) {
      throw new Error(`reg-suit output has an unsafe path: ${relative}`);
    }
    const contentType =
      relative === "detector.wasm"
        ? "application/wasm"
        : CONTENT_TYPES.get(path.extname(relative).toLowerCase());
    if (!contentType) throw new Error(`reg-suit output has an unsupported file type: ${relative}`);
    if (stat.size > MAX_FILE_BYTES)
      throw new Error(`reg-suit output file is too large: ${relative}`);
    if (collected.length >= MAX_FILES) throw new Error("reg-suit output contains too many files");
    collected.push({ absolute, path: relative, contentType, size: stat.size });
  }
  return collected;
}

function snapshotPath(filePath, snapshotVersion) {
  return `snapshots/${snapshotVersion}/${filePath}`;
}

function readReport(file) {
  let report;
  try {
    report = JSON.parse(readFileSync(file.absolute, "utf8"));
  } catch {
    throw new Error("reg-suit output has an invalid out.json report");
  }
  if (
    !report ||
    typeof report !== "object" ||
    Array.isArray(report) ||
    report.actualDir !== "actual" ||
    report.expectedDir !== "expected" ||
    report.diffDir !== "diff" ||
    !Array.isArray(report.actualItems)
  ) {
    throw new Error("reg-suit output has an unexpected out.json shape");
  }
  return report;
}

/**
 * Build an attempt-scoped report bundle and a validated TSV manifest.
 * @param {{ sourceDir: string, bundleDir: string, publicationId?: string, skipPassedActual?: boolean, contentAddressedActual?: boolean, referencedActual?: string[], captureTests?: Map<string, string> | null }} options
 */
export function buildVisualPublishBundle({
  sourceDir,
  bundleDir,
  publicationId,
  skipPassedActual = false,
  contentAddressedActual = false,
  referencedActual = [],
  captureTests = null,
}) {
  if (!sourceDir || !bundleDir) throw new Error("sourceDir and bundleDir are required");
  if (!isPublicationId(publicationId)) throw new Error("a valid publicationId is required");
  requireDirectory(sourceDir, "reg-suit output");
  const files = collectFiles(sourceDir).sort((a, b) => a.path.localeCompare(b.path));
  if (files.length === 0) throw new Error("reg-suit output is empty");
  const reportFile = files.find((file) => file.path === "out.json");
  if (!reportFile) throw new Error("reg-suit output has no out.json report");

  let totalBytes = 0;
  const snapshotInput = createHash("sha256");
  snapshotInput.update(`publication-id\t${publicationId}\n`);
  for (const file of files) {
    const bytes = readFileSync(file.absolute);
    snapshotInput.update(
      `${file.path}\t${file.contentType}\t${bytes.length}\t${createHash("sha256").update(bytes).digest("hex")}\n`,
    );
  }
  const snapshotVersion = snapshotInput.digest("hex");
  const sourceReport = readReport(reportFile);
  // A pull request snapshot is never a baseline (every PR is keyed to its fork
  // point on the default branch), so its unchanged captures are PUTs nobody
  // reads: the report's Passed tab lists them without images. Both reports
  // then list only the captures that are uploaded, and say so.
  const skippedActual =
    skipPassedActual && Array.isArray(sourceReport.passedItems)
      ? new Set(sourceReport.passedItems)
      : new Set();
  if (skippedActual.size > 0) {
    sourceReport.actualItems = sourceReport.actualItems.filter((name) => !skippedActual.has(name));
    sourceReport.partialActual = true;
  }
  // A main snapshot is the next baseline, and nearly every capture in it is
  // byte-identical to the one before. Each actual PNG is stored once under its
  // content hash and the report names it in `actualBlobs`; the publisher skips
  // a blob that already exists, so a merge uploads only what changed.
  const blobHashes = new Map();
  if (contentAddressedActual) {
    for (const file of files) {
      if (!file.path.startsWith("actual/") || !file.path.endsWith(".png")) continue;
      const name = file.path.slice("actual/".length);
      if (skippedActual.has(name) || name.includes("/")) continue;
      blobHashes.set(name, createHash("sha256").update(readFileSync(file.absolute)).digest("hex"));
    }
    if (blobHashes.size > 0) sourceReport.actualBlobs = Object.fromEntries(blobHashes);
    // The test that took each capture, so a later pull request can tell a surface it retired
    // (its test is gone) from one it lost (its test still runs) (scripts/visual-publish-artifacts.mjs).
    if (captureTests && captureTests.size > 0) {
      sourceReport.actualTests = Object.fromEntries(
        sourceReport.actualItems
          .filter((name) => captureTests.has(name))
          .map((name) => [name, captureTests.get(name)]),
      );
    }
  }
  // A capture that matched main's own hash (scripts/visual-baseline-plan.mjs) is a blob the
  // bucket already holds: the bundle names it and the publisher checks it is there, instead of
  // compressing, carrying and re-uploading the same bytes on every merge.
  const referencedHashes = new Set(
    referencedActual.filter((name) => blobHashes.has(name)).map((name) => blobHashes.get(name)),
  );
  const markerReport = {
    ...sourceReport,
    actualDir: `snapshots/${snapshotVersion}/actual`,
    expectedDir: `snapshots/${snapshotVersion}/expected`,
    diffDir: `snapshots/${snapshotVersion}/diff`,
    snapshotVersion,
    publicationId,
  };
  const snapshotReport = {
    ...markerReport,
    actualDir: "actual",
    expectedDir: "expected",
    diffDir: "diff",
  };

  // The report viewer reads an expected image only for a changed or deleted
  // item; a passed item shows its actual image and a new one has no expected.
  // `expected/` is a copy of the whole baseline (about as many PNGs as
  // `actual/`), so uploading it all doubled the Tier-1 PUTs of every run for
  // images nothing ever loads. Next runs' baselines read `actual/` only. A
  // report without both lists keeps every expected image.
  const neededExpected =
    Array.isArray(sourceReport.failedItems) && Array.isArray(sourceReport.deletedItems)
      ? new Set([...sourceReport.failedItems, ...sourceReport.deletedItems])
      : null;

  rmSync(bundleDir, { recursive: true, force: true });
  const manifest = [];
  const outputFiles = [];
  const blobsQueued = new Set();
  for (const file of files) {
    const blobName = file.path.startsWith("actual/") ? file.path.slice("actual/".length) : "";
    if (blobHashes.has(blobName)) {
      const hash = blobHashes.get(blobName);
      if (!blobsQueued.has(hash)) {
        blobsQueued.add(hash);
        outputFiles.push({
          path: `blobs/${hash}.png`,
          contentType: file.contentType,
          ...(referencedHashes.has(hash)
            ? { reference: true }
            : { bytes: readFileSync(file.absolute) }),
        });
      }
      continue;
    }
    if (skippedActual.has(file.path.replace(/^actual\//u, "")) && file.path.startsWith("actual/")) {
      continue;
    }
    if (
      neededExpected &&
      file.path.startsWith("expected/") &&
      !neededExpected.has(file.path.slice("expected/".length))
    ) {
      continue;
    }
    const publishPath = snapshotPath(file.path, snapshotVersion);
    if (file.path === "out.json") {
      outputFiles.push({
        path: publishPath,
        contentType: file.contentType,
        bytes: Buffer.from(JSON.stringify(snapshotReport)),
      });
      outputFiles.push({
        path: "out.json",
        contentType: file.contentType,
        bytes: Buffer.from(JSON.stringify(markerReport)),
      });
      continue;
    }
    outputFiles.push({
      path: publishPath,
      contentType: file.contentType,
      bytes: readFileSync(file.absolute),
    });
  }
  for (const outputFile of outputFiles) {
    const { path: publishPath, contentType, bytes } = outputFile;
    if (outputFile.reference) {
      manifest.push(`${publishPath}\t${contentType}\tref`);
      continue;
    }
    totalBytes += bytes.length;
    if (bytes.length > MAX_FILE_BYTES) {
      throw new Error(`reg-suit output file is too large: ${publishPath}`);
    }
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error("reg-suit output exceeds the publisher limits");
    }
    const output = path.join(bundleDir, "payload", `${publishPath}.gz`);
    mkdirSync(path.dirname(output), { recursive: true });
    // A PNG is already deflated: level 9 spent seconds on ~1,700 images to save almost nothing.
    writeFileSync(output, gzipSync(bytes, { level: contentType === "image/png" ? 1 : 9 }), {
      flag: "wx",
    });
    manifest.push(`${publishPath}\t${contentType}`);
  }
  writeFileSync(path.join(bundleDir, "manifest.tsv"), `${manifest.join("\n")}\n`, { flag: "wx" });
  return {
    count: outputFiles.length,
    totalBytes,
    snapshotVersion,
    publicationId,
  };
}

/**
 * The unchanged names whose blob the public bucket still serves. A reference is only safe to
 * emit for one: the publisher has no bytes to fall back on, and the pruner can race a stale
 * baseline. Anything that cannot be confirmed is carried instead.
 */
export async function heldNames({ names, hashes, bucket, fetchImpl = fetch, limit = 32 }) {
  const held = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < names.length) {
      const name = names[cursor++];
      const hash = hashes[name];
      if (!hash) continue;
      try {
        const response = await fetchImpl(`https://${bucket}.s3.amazonaws.com/blobs/${hash}.png`, {
          method: "HEAD",
          signal: AbortSignal.timeout(15_000),
        });
        if (response.status === 200) held.push(name);
      } catch {
        // Unconfirmed: carry the bytes.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, names.length) }, worker));
  return held;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const onMain = process.env.GITHUB_EVENT_NAME !== "pull_request";
    const unchanged = onMain
      ? (readPlan(undefined, {
          key: process.env.REG_EXPECTED_KEY ?? "",
          version: process.env.REG_EXPECTED_VERSION ?? "",
        })?.unchanged ?? [])
      : [];
    const referencedActual =
      unchanged.length > 0
        ? await heldNames({
            names: unchanged,
            hashes: hashScreenshots(
              path.join(path.resolve(process.env.VISUAL_PUBLISH_SOURCE ?? ".reg"), "actual"),
            ),
            bucket: process.env.REG_SUIT_S3_BUCKET_NAME || DEFAULT_BUCKET,
          })
        : [];
    const result = buildVisualPublishBundle({
      sourceDir: path.resolve(process.env.VISUAL_PUBLISH_SOURCE ?? ".reg"),
      bundleDir: path.resolve(process.env.VISUAL_PUBLISH_BUNDLE ?? ".reg-publish-bundle"),
      publicationId: publicationIdFromEnv(),
      skipPassedActual: process.env.GITHUB_EVENT_NAME === "pull_request",
      contentAddressedActual: process.env.GITHUB_EVENT_NAME !== "pull_request",
      referencedActual,
      captureTests:
        onMain && process.env.VISUAL_EXPECTED_CAPTURE_MANIFEST
          ? readCaptureManifest(process.env.VISUAL_EXPECTED_CAPTURE_MANIFEST)
          : null,
    });
    console.log(
      `visual-build-publish-bundle: prepared ${result.count} files (${result.totalBytes} bytes) for snapshot ${result.snapshotVersion}`,
    );
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `snapshot_version=${result.snapshotVersion}\n`);
      appendFileSync(process.env.GITHUB_OUTPUT, `publication_id=${result.publicationId}\n`);
    }
  } catch (error) {
    console.error(`visual-build-publish-bundle: ${error.message}`);
    process.exitCode = 1;
  }
}
