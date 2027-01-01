import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";

export const COMMIT = "a".repeat(40);

export const VERSION_1 = "b".repeat(64);

export const VERSION_2 = "c".repeat(64);

export const VERSION_3 = "d".repeat(64);

export const BUCKET = "diveday-vrt";

export const PR = "3325";

export const COMMANDS = {
  HeadObjectCommand: class HeadObjectCommand {
    constructor(input) {
      this.input = input;
    }
  },
  GetObjectCommand: class GetObjectCommand {
    constructor(input) {
      this.input = input;
    }
  },
  PutObjectCommand: class PutObjectCommand {
    constructor(input) {
      this.input = input;
    }
  },
  CopyObjectCommand: class CopyObjectCommand {
    constructor(input) {
      this.input = input;
    }
  },
};

export function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function checksum(bytes) {
  return Buffer.from(digest(bytes), "hex").toString("base64");
}

export function s3Error(name, status) {
  return Object.assign(new Error(name), {
    name,
    Code: name,
    $metadata: { httpStatusCode: status },
  });
}

export function fixture({
  version = VERSION_1,
  publicationId = "4101-1",
  capture = "capture one",
  index = "<main>visual report</main>",
  detector = false,
  worker = false,
  count = 1,
} = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "diveday-sdk-publisher-"));
  const bundle = path.join(root, "bundle");
  const payload = path.join(bundle, "payload");
  mkdirSync(payload, { recursive: true });
  const entries = [];
  for (let index = 0; index < count; index++) {
    const name = count === 1 ? "capture.png" : `capture-${String(index).padStart(3, "0")}.png`;
    for (const [directory, type, content] of [
      ["actual", "image/png", `${capture} actual ${index}`],
      ["expected", "image/png", `expected ${index}`],
      ["diff", "image/png", `diff ${index}`],
    ]) {
      entries.push({
        key: `snapshots/${version}/${directory}/${name}`,
        contentType: type,
        bytes: Buffer.from(content),
      });
    }
  }
  entries.push({
    key: `snapshots/${version}/index.html`,
    contentType: "text/html",
    bytes: Buffer.from(index),
  });
  if (detector)
    entries.push({
      key: `snapshots/${version}/detector.wasm`,
      contentType: "application/wasm",
      bytes: Buffer.from([0, 97, 115, 109]),
    });
  if (worker)
    entries.push({
      key: `snapshots/${version}/worker.js`,
      contentType: "application/javascript",
      bytes: Buffer.from("self.onmessage = () => {};"),
    });
  entries.push({
    key: `snapshots/${version}/out.json`,
    contentType: "application/json",
    bytes: Buffer.from(
      JSON.stringify({
        actualDir: "actual",
        expectedDir: "expected",
        diffDir: "diff",
        snapshotVersion: version,
        publicationId,
        actualItems: Array.from({ length: count }, (_, i) =>
          count === 1 ? "capture.png" : `capture-${String(i).padStart(3, "0")}.png`,
        ),
      }),
    ),
  });
  entries.push({
    key: "out.json",
    contentType: "application/json",
    bytes: Buffer.from(
      JSON.stringify({
        actualDir: `snapshots/${version}/actual`,
        expectedDir: `snapshots/${version}/expected`,
        diffDir: `snapshots/${version}/diff`,
        snapshotVersion: version,
        publicationId,
        actualItems: Array.from({ length: count }, (_, i) =>
          count === 1 ? "capture.png" : `capture-${String(i).padStart(3, "0")}.png`,
        ),
      }),
    ),
  });
  entries.sort((a, b) => a.key.localeCompare(b.key));
  for (const entry of entries) {
    entry.gz = gzipSync(entry.bytes, { level: 9 });
    const file = path.join(payload, `${entry.key}.gz`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, entry.gz);
  }
  writeFileSync(
    path.join(bundle, "manifest.tsv"),
    `${entries.map((entry) => `${entry.key}\t${entry.contentType}`).join("\n")}\n`,
  );
  return {
    root,
    bundle,
    entries,
    publicationId,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** @typedef {{ key: string, bytes: Buffer, contentType: string, prNumber?: string, snapshotVersion?: string }} Upload */
/** @typedef {{ publicationId?: string, checksumPresent?: boolean, metadataOverrides?: Record<string, string> }} UploadDetails */
/** @typedef {{ ContentLength: number, ContentType: string, ContentEncoding: string, Metadata: Record<string, string>, ETag: string }} ObjectFacts */
/** @typedef {{ ChecksumSHA256?: string, ChecksumCRC64NVME?: string, LastModified?: Date }} ObjectStamps */
/** @typedef {{ bytes: Buffer, head: ObjectFacts & ObjectStamps }} StoredObject */
/** @typedef {{ Bucket: string, Key: string, IfMatch?: string, IfNoneMatch?: string, ChecksumMode?: string, CopySource?: string, CopySourceIfMatch?: string }} Conditions */
/** @typedef {{ Body: AsyncIterable<Buffer>, ContentLength: number, ContentType: string, ChecksumSHA256: string, Metadata: Record<string, string> }} PutBody */
/** @typedef {Conditions & PutBody} PutInput */
/** @typedef {{ key: string, input: PutInput, objects: Map<string, StoredObject> }} Put */
/** @typedef {{ initial?: Map<string, StoredObject>, onPut?: (put: Put) => unknown }} Bucket */
/** @typedef {{ failPutKey?: string, conflictOnceKey?: string, hangHeadKey?: string, hangGetKey?: string }} Faults */

/**
 * @param {Upload & UploadDetails} upload
 * @returns {StoredObject}
 */
export function storedObject({
  key,
  bytes,
  contentType,
  prNumber = PR,
  snapshotVersion,
  publicationId,
  checksumPresent = true,
  metadataOverrides = {},
}) {
  /** @type {Record<string, string>} */
  const metadata = {
    "diveday-sha256": digest(bytes),
    "diveday-size": String(bytes.length),
    "diveday-pr-number": prNumber || "None",
    ...metadataOverrides,
  };
  if (key.endsWith("/out.json") && snapshotVersion)
    metadata["diveday-snapshot-version"] = snapshotVersion;
  if (key === `${BUCKET}/${COMMIT}/out.json` && publicationId)
    metadata["diveday-publication-id"] = publicationId;
  const etag = `"${digest(bytes).slice(0, 32)}"`;
  /** @type {ObjectFacts & ObjectStamps} */
  const head = {
    ContentLength: bytes.length,
    ContentType: contentType,
    ContentEncoding: "gzip",
    Metadata: metadata,
    ETag: etag,
  };
  if (checksumPresent) head.ChecksumSHA256 = checksum(bytes);
  else head.ChecksumCRC64NVME = "crc64-only";
  return { bytes: Buffer.from(bytes), head };
}

export function mapFromFixture(
  f,
  { version = VERSION_1, prNumber = PR, checksumPresent = true } = {},
) {
  const result = new Map();
  for (const entry of f.entries) {
    const key = `${BUCKET}/${COMMIT}/${entry.key}`;
    result.set(
      key,
      storedObject({
        key,
        bytes: entry.gz,
        contentType: entry.contentType,
        prNumber,
        snapshotVersion: entry.key === "out.json" ? version : undefined,
        publicationId: entry.key === "out.json" ? f.publicationId : undefined,
        checksumPresent,
      }),
    );
  }
  return result;
}

/** @param {Bucket & Faults} options */
export function fakeS3({
  initial = new Map(),
  failPutKey = "",
  conflictOnceKey = "",
  hangHeadKey = "",
  hangGetKey = "",
  onPut,
} = {}) {
  const objects = new Map(initial);
  const events = [];
  let active = 0;
  let maxActive = 0;
  let conflictUsed = false;
  const client = {
    objects,
    events,
    get maxActive() {
      return maxActive;
    },
    /**
     * @param {{ input: PutInput }} command
     * @param {{ abortSignal?: AbortSignal }} options
     */
    async send(command, { abortSignal } = {}) {
      if (abortSignal?.aborted) throw abortSignal.reason;
      const kind = command.constructor.name;
      const input = command.input;
      const key = `${input.Bucket}/${input.Key}`;
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        if (kind === "HeadObjectCommand") {
          events.push(["HEAD", key, input.ChecksumMode]);
          if (hangHeadKey === key) {
            await new Promise((_resolve, reject) => {
              abortSignal?.addEventListener("abort", () => reject(abortSignal.reason), {
                once: true,
              });
            });
          }
          const stored = objects.get(key);
          if (!stored) throw s3Error("NotFound", 404);
          return structuredClone(stored.head);
        }
        if (kind === "GetObjectCommand") {
          events.push(["GET", key, input.IfMatch]);
          const stored = objects.get(key);
          if (!stored) throw s3Error("NoSuchKey", 404);
          if (input.IfMatch !== stored.head.ETag) throw s3Error("PreconditionFailed", 412);
          if (hangGetKey === key) {
            return {
              ContentLength: stored.head.ContentLength,
              ContentType: stored.head.ContentType,
              ContentEncoding: stored.head.ContentEncoding,
              Body: new Readable({ read() {} }),
            };
          }
          return {
            ContentLength: stored.head.ContentLength,
            ContentType: stored.head.ContentType,
            ContentEncoding: stored.head.ContentEncoding,
            Body: Readable.from([stored.bytes]),
          };
        }
        if (kind === "PutObjectCommand") {
          events.push(["PUT_START", key, input.IfNoneMatch ?? input.IfMatch]);
          await onPut?.({ key, input, objects });
          if (failPutKey === key) throw new Error(`injected upload failure at ${key}`);
          if (conflictOnceKey === key && !conflictUsed) {
            conflictUsed = true;
            const competingChunks = [];
            for await (const chunk of input.Body) competingChunks.push(chunk);
            const competingBytes = Buffer.concat(competingChunks);
            objects.set(
              key,
              storedObject({
                key,
                bytes: competingBytes,
                contentType: input.ContentType,
                prNumber:
                  input.Metadata["diveday-pr-number"] === "None"
                    ? ""
                    : input.Metadata["diveday-pr-number"],
                snapshotVersion: input.Metadata["diveday-snapshot-version"],
                metadataOverrides: input.Metadata,
              }),
            );
            events.push(["REMOTE_PUT", key]);
            throw s3Error("ConditionalRequestConflict", 409);
          }
          const current = objects.get(key);
          if (input.IfNoneMatch === "*" && current) throw s3Error("PreconditionFailed", 412);
          if (input.IfMatch && (!current || current.head.ETag !== input.IfMatch))
            throw s3Error("PreconditionFailed", 412);
          const chunks = [];
          for await (const chunk of input.Body) {
            if (abortSignal?.aborted) throw abortSignal.reason;
            chunks.push(chunk);
          }
          const bytes = Buffer.concat(chunks);
          if (bytes.length !== input.ContentLength || checksum(bytes) !== input.ChecksumSHA256) {
            throw new Error(`bad request checksum at ${key}`);
          }
          const next = storedObject({
            key,
            bytes,
            contentType: input.ContentType,
            prNumber:
              input.Metadata["diveday-pr-number"] === "None"
                ? ""
                : input.Metadata["diveday-pr-number"],
            snapshotVersion: input.Metadata["diveday-snapshot-version"],
            metadataOverrides: input.Metadata,
          });
          if (!Object.hasOwn(input.Metadata, "diveday-pr-number")) {
            delete next.head.Metadata["diveday-pr-number"];
          }
          objects.set(key, next);
          events.push(["PUT_DONE", key, input.IfNoneMatch ?? input.IfMatch]);
          await delay(1);
          return { ChecksumSHA256: checksum(bytes) };
        }
        if (kind === "CopyObjectCommand") {
          events.push(["COPY", key, input.CopySource]);
          const stored = objects.get(key);
          if (!stored) throw s3Error("NoSuchKey", 404);
          if (input.CopySource !== key) throw new Error("only a copy onto itself is expected");
          if (input.CopySourceIfMatch !== stored.head.ETag)
            throw s3Error("PreconditionFailed", 412);
          stored.head.LastModified = new Date();
          stored.head.Metadata = { ...input.Metadata };
          return {};
        }
        throw new Error(`unexpected fake S3 command ${kind}`);
      } finally {
        active--;
      }
    },
    destroy() {},
  };
  return client;
}

export function args(f, client, overrides = {}) {
  return {
    client,
    commands: COMMANDS,
    bundle: f.bundle,
    actualKey: COMMIT,
    snapshotVersion: VERSION_1,
    publicationId: f.publicationId,
    bucket: BUCKET,
    prNumber: PR,
    requestTimeoutMs: 250,
    ...overrides,
  };
}
