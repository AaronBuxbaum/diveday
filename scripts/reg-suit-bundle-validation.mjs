import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const MAX_FILES = 10_000;
const MAX_FILE_BYTES = 101_000_000;
const MAX_TOTAL_BYTES = 8_100_000_000;
const MAX_MANIFEST_BYTES = 4_000_000;
const MAX_REPORT_COMPRESSED_BYTES = 4_000_000;
const MAX_REPORT_BYTES = 32_000_000;
const MAX_REPORT_ITEMS = 10_000;
const SAFE_PATH = /^[A-Za-z0-9._/-]+$/u;
export const MAX_BLOB_BYTES = 20_000_000;
export const BLOB_KEY = /^blobs\/([0-9a-f]{64})\.png$/u;

function blobHash(key) {
  const match = BLOB_KEY.exec(key);
  if (!match) throw new Error(`publisher blob has no content address: ${key}`);
  return match[1];
}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/u;
const TYPES = new Set([
  "application/json",
  "application/javascript",
  "application/octet-stream",
  "application/wasm",
  "image/gif",
  "image/png",
  "image/svg+xml",
  "image/webp",
  "image/x-icon",
  "text/css",
  "text/html",
  "text/plain",
  "font/otf",
  "font/ttf",
  "font/woff",
  "font/woff2",
]);
const TYPES_BY_EXTENSION = new Map([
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

export function aborted(signal) {
  if (signal.aborted) throw signal.reason ?? new Error("publisher aborted");
}

function inside(root, candidate) {
  return candidate.startsWith(`${root}${path.sep}`);
}

function requireSafePath(key) {
  if (
    !SAFE_PATH.test(key) ||
    key.startsWith("/") ||
    key.includes("\\") ||
    key.includes("//") ||
    key.split("/").some((part) => part === "." || part === "..")
  ) {
    throw new Error("publisher manifest contains an unsafe object path");
  }
}

function classifyKey(key, contentType, snapshotVersion) {
  if (BLOB_KEY.test(key)) {
    if (contentType !== "image/png") throw new Error(`blob must be image/png: ${key}`);
    return "blob";
  }
  if (key === "out.json") {
    if (contentType !== "application/json") throw new Error("out.json must be application/json");
    return "marker";
  }

  const prefix = `snapshots/${snapshotVersion}/`;
  if (!key.startsWith(prefix)) {
    throw new Error(`publisher object is outside snapshot ${snapshotVersion}: ${key}`);
  }
  const relative = key.slice(prefix.length);
  if (relative === "out.json") {
    if (contentType !== "application/json") {
      throw new Error("snapshot out.json must be application/json");
    }
    return "snapshot-asset";
  }
  if (relative === "index.html") {
    if (contentType !== "text/html") throw new Error("snapshot index.html must be text/html");
    return "snapshot-asset";
  }
  if (relative === "worker.js") {
    if (contentType !== "application/javascript") {
      throw new Error("snapshot worker.js must be application/javascript");
    }
    return "snapshot-asset";
  }
  if (relative === "detector.wasm") {
    if (contentType !== "application/wasm") {
      throw new Error("snapshot detector.wasm must be application/wasm");
    }
    return "snapshot-asset";
  }
  const slash = relative.indexOf("/");
  if (slash < 1 || !["actual", "expected", "diff"].includes(relative.slice(0, slash))) {
    throw new Error(`publisher object is outside the versioned image directories: ${key}`);
  }
  if (contentType === "application/wasm" || !TYPES.has(contentType)) {
    throw new Error(`unsupported publisher content type for ${key}`);
  }
  const expectedType = TYPES_BY_EXTENSION.get(path.extname(relative).toLowerCase());
  if (!expectedType || expectedType !== contentType) {
    throw new Error(`publisher content type does not match its extension: ${key}`);
  }
  if (relative.toLowerCase().endsWith(".wasm")) {
    throw new Error(`WebAssembly is allowed only at the root detector.wasm key`);
  }
  return "snapshot-asset";
}

async function sha256File(file, signal, onChunk) {
  const hash = createHash("sha256");
  const stream = createReadStream(file);
  const stop = () => stream.destroy(signal.reason ?? new Error("publisher aborted"));
  signal.addEventListener("abort", stop, { once: true });
  try {
    for await (const chunk of stream) {
      aborted(signal);
      hash.update(chunk);
      onChunk?.(chunk.length);
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
  aborted(signal);
  return hash.digest("hex");
}

function readVersionedReport(marker) {
  if (marker.size > MAX_REPORT_COMPRESSED_BYTES) {
    throw new Error("compressed out.json exceeds publisher report limit");
  }
  let json;
  try {
    const compressed = marker.bytes;
    json = gunzipSync(compressed, {
      maxOutputLength: MAX_REPORT_BYTES,
    }).toString("utf8");
  } catch {
    throw new Error("out.json is not a bounded gzip report");
  }
  let report;
  try {
    report = JSON.parse(json);
  } catch {
    throw new Error("out.json is not valid JSON");
  }
  if (
    !report ||
    typeof report !== "object" ||
    Array.isArray(report) ||
    report.actualDir !== `snapshots/${marker.snapshotVersion}/actual` ||
    report.expectedDir !== `snapshots/${marker.snapshotVersion}/expected` ||
    report.diffDir !== `snapshots/${marker.snapshotVersion}/diff` ||
    report.snapshotVersion !== marker.snapshotVersion ||
    report.publicationId !== marker.publicationId ||
    !Array.isArray(report.actualItems) ||
    report.actualItems.length > MAX_REPORT_ITEMS
  ) {
    throw new Error("out.json does not describe the requested snapshot version");
  }
  const names = new Set();
  for (const name of report.actualItems) {
    if (typeof name !== "string" || !SAFE_NAME.test(name) || names.has(name)) {
      throw new Error("out.json contains an unsafe or duplicate actual item");
    }
    names.add(name);
  }
  const blobs = readBlobMap(report.actualBlobs, names);
  return { actualItems: [...names], blobs };
}

/** `actualBlobs` maps a capture name to the sha-256 of its PNG; every name must be a real item. */
function readBlobMap(value, names) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("out.json actualBlobs must be an object");
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_REPORT_ITEMS) throw new Error("out.json actualBlobs is too large");
  for (const [name, hash] of entries) {
    if (!names.has(name) || typeof hash !== "string" || !/^[0-9a-f]{64}$/u.test(hash)) {
      throw new Error(`out.json actualBlobs has an unsafe entry: ${name}`);
    }
  }
  return value;
}

export async function validateBundle({
  bundle,
  actualKey,
  snapshotVersion,
  publicationId,
  bucket,
  prNumber,
  signal,
  onEvent,
}) {
  aborted(signal);
  if (!/^[0-9a-f]{40}$/u.test(actualKey ?? "")) throw new Error("invalid immutable snapshot key");
  if (!/^[0-9a-f]{64}$/u.test(snapshotVersion ?? "")) throw new Error("invalid snapshot version");
  if (!/^([1-9][0-9]{0,19})-([1-9][0-9]{0,5})$/u.test(publicationId ?? "")) {
    throw new Error("invalid publication identity");
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(bucket ?? ""))
    throw new Error("invalid S3 bucket");
  if (prNumber && !/^[1-9][0-9]*$/u.test(prNumber)) throw new Error("invalid PR number");

  const bundleStat = lstatSync(bundle);
  if (!bundleStat.isDirectory() || bundleStat.isSymbolicLink()) {
    throw new Error("bundle must be a real directory");
  }
  const root = realpathSync(bundle);
  const payloadDir = path.join(root, "payload");
  const manifestFile = path.join(root, "manifest.tsv");
  const manifestStat = lstatSync(manifestFile);
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    throw new Error("manifest must be a regular file");
  }
  if (manifestStat.size > MAX_MANIFEST_BYTES)
    throw new Error("publisher manifest exceeds size limit");
  const payloadStat = lstatSync(payloadDir);
  if (
    !payloadStat.isDirectory() ||
    payloadStat.isSymbolicLink() ||
    realpathSync(payloadDir) !== payloadDir
  ) {
    throw new Error("payload must be a real directory inside the bundle");
  }
  const payloadRoot = realpathSync(payloadDir);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let manifestText;
  try {
    manifestText = decoder.decode(readFileSync(manifestFile));
  } catch {
    throw new Error("publisher manifest must be valid UTF-8");
  }

  const entries = [];
  const keys = new Set();
  let totalBytes = 0;
  let marker;
  for (const line of manifestText.split(/\r?\n/u)) {
    aborted(signal);
    if (!line) continue;
    if (entries.length >= MAX_FILES) throw new Error("publisher manifest exceeds file-count limit");
    const fields = line.split("\t");
    if (fields.length !== 2 && !(fields.length === 3 && fields[2] === "ref")) {
      throw new Error("malformed publisher manifest");
    }
    const [key, contentType] = fields;
    requireSafePath(key);
    if (keys.has(key)) throw new Error(`publisher manifest contains a duplicate key: ${key}`);
    keys.add(key);
    const kind = classifyKey(key, contentType, snapshotVersion);
    // Only a push to main stores content-addressed images; a pull request bundle never may.
    if (kind === "blob" && prNumber) {
      throw new Error(`a pull request cannot publish a blob: ${key}`);
    }
    if (fields.length === 3) {
      // A reference carries no payload: it asks the publisher to confirm that a blob this
      // publisher already wrote under that content address is still in the bucket.
      if (kind !== "blob") throw new Error(`only a blob can be a reference: ${key}`);
      entries.push({ key, contentType, kind: "blob-ref", blobSha256: blobHash(key) });
      continue;
    }
    const file = path.join(payloadDir, `${key}.gz`);
    const fileStat = lstatSync(file);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      throw new Error(`publisher payload must be a regular file: ${key}`);
    }
    if (kind === "marker" && fileStat.size > MAX_REPORT_COMPRESSED_BYTES) {
      throw new Error("compressed out.json exceeds publisher report limit");
    }
    if (fileStat.size > MAX_FILE_BYTES) throw new Error(`publisher payload is too large: ${key}`);
    const resolvedFile = realpathSync(file);
    if (!inside(payloadRoot, resolvedFile))
      throw new Error(`publisher payload escapes its root: ${key}`);
    totalBytes += fileStat.size;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error("publisher payload exceeds size limit");
    const entry = { key, contentType, kind, file, size: fileStat.size };
    if (kind === "marker") marker = entry;
    entries.push(entry);
  }
  if (!entries.length || !marker)
    throw new Error("publisher manifest must contain exactly one out.json marker");

  for (const entry of entries) {
    if (entry.kind === "blob-ref") continue;
    entry.sha256 = await sha256File(entry.file, signal, (size) =>
      onEvent("preflight-chunk", entry.key, size),
    );
    if (entry.kind === "blob") {
      let png;
      try {
        png = gunzipSync(readFileSync(entry.file), {
          maxOutputLength: MAX_BLOB_BYTES,
        });
      } catch {
        throw new Error(`blob is not a bounded gzip image: ${entry.key}`);
      }
      entry.blobSha256 = createHash("sha256").update(png).digest("hex");
      if (
        !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ||
        `blobs/${entry.blobSha256}.png` !== entry.key
      ) {
        throw new Error(`blob content does not match its content address: ${entry.key}`);
      }
    }
  }
  marker.snapshotVersion = snapshotVersion;
  marker.publicationId = publicationId;
  const { actualItems, blobs } = readVersionedReport({
    ...marker,
    bytes: readFileSync(marker.file),
  });
  const localReportEntry = entries.find(
    (entry) => entry.key === `snapshots/${snapshotVersion}/out.json`,
  );
  if (!localReportEntry) throw new Error("snapshot bundle is missing its local out.json report");
  let localReport;
  try {
    localReport = JSON.parse(
      gunzipSync(readFileSync(localReportEntry.file), {
        maxOutputLength: MAX_REPORT_BYTES,
      }).toString("utf8"),
    );
  } catch {
    throw new Error("snapshot out.json is not a bounded gzip report");
  }
  if (
    !localReport ||
    typeof localReport !== "object" ||
    Array.isArray(localReport) ||
    localReport.actualDir !== "actual" ||
    localReport.expectedDir !== "expected" ||
    localReport.diffDir !== "diff" ||
    localReport.snapshotVersion !== snapshotVersion ||
    localReport.publicationId !== publicationId ||
    JSON.stringify(localReport.actualItems) !== JSON.stringify(actualItems) ||
    JSON.stringify(localReport.actualBlobs ?? {}) !== JSON.stringify(blobs)
  ) {
    throw new Error("snapshot out.json does not match the root publication marker");
  }
  const actualKeys = new Set(
    entries.filter((entry) => entry.kind === "snapshot-asset").map((entry) => entry.key),
  );
  const blobKeys = new Set(
    entries.filter((entry) => entry.kind === "blob" || entry.kind === "blob-ref").map((e) => e.key),
  );
  for (const hash of new Set(Object.values(blobs))) {
    if (!blobKeys.has(`blobs/${hash}.png`)) {
      throw new Error(`out.json names a blob that is missing from the publisher manifest: ${hash}`);
    }
  }
  for (const entry of entries) {
    if (entry.kind !== "blob" && entry.kind !== "blob-ref") continue;
    if (!Object.values(blobs).includes(blobHash(entry.key))) {
      throw new Error(`publisher manifest has a blob no report entry names: ${entry.key}`);
    }
  }
  for (const name of actualItems) {
    if (Object.hasOwn(blobs, name)) continue;
    if (!actualKeys.has(`snapshots/${snapshotVersion}/actual/${name}`)) {
      throw new Error(`out.json actual item is missing from the publisher manifest: ${name}`);
    }
  }
  return {
    entries,
    marker,
    assets: entries.filter((entry) => entry.kind !== "marker"),
  };
}
