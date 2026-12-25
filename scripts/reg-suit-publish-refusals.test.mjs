// Bundles the publisher refuses, and the reads and uploads it abandons on a deadline or a cancellation.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { test } from "vitest";
import {
  args,
  BUCKET,
  COMMIT,
  checksum,
  digest,
  fakeS3,
  fixture,
  mapFromFixture,
  VERSION_1,
  VERSION_2,
} from "./reg-suit-publish.fixtures.mjs";
import { publishBundle } from "./reg-suit-publish-bundle.mjs";

const invalidBundleCases = [
  {
    name: "foreign snapshot prefix",
    edit: (text) => text.replace(`snapshots/${VERSION_1}/actual`, `snapshots/${VERSION_2}/actual`),
  },
  {
    name: "path traversal",
    edit: (text) =>
      text.replace(
        `snapshots/${VERSION_1}/actual/capture.png`,
        `snapshots/${VERSION_1}/actual/../escape.png`,
      ),
  },
  { name: "duplicate key", edit: (text) => `${text}${text.split("\n")[0]}\n` },
  {
    name: "unsupported root key",
    edit: (text) => `${text}arbitrary.js\tapplication/javascript\n`,
  },
];

function httpResponse(statusCode, headers, body) {
  return { statusCode, headers, body };
}

function httpError(statusCode, code) {
  return httpResponse(
    statusCode,
    { "content-type": "application/xml", "x-amz-request-id": "mock-request" },
    Readable.from([
      Buffer.from(
        `<Error><Code>${code}</Code><Message>${code}</Message><RequestId>mock-request</RequestId></Error>`,
      ),
    ]),
  );
}

function sdkTransport() {
  const objects = new Map();
  const requests = [];
  const handler = {
    async handle(request, { abortSignal } = {}) {
      if (abortSignal?.aborted) throw abortSignal.reason;
      const url = new URL(request.path, "http://s3.test");
      const pathParts = url.pathname.split("/").filter(Boolean);
      const bucket = pathParts.shift();
      const key = decodeURIComponent(pathParts.join("/"));
      const headers = Object.fromEntries(
        Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]),
      );
      requests.push({ method: request.method, bucket, key, headers });
      const current = objects.get(`${bucket}/${key}`);
      if (request.method === "HEAD") {
        if (!current) return { response: httpError(404, "NotFound") };
        return {
          response: httpResponse(200, current.httpHeaders, Readable.from([])),
        };
      }
      if (request.method === "GET") {
        if (!current) return { response: httpError(404, "NoSuchKey") };
        if (headers["if-match"] !== current.httpHeaders.etag)
          return { response: httpError(412, "PreconditionFailed") };
        return {
          response: httpResponse(200, current.httpHeaders, Readable.from([current.bytes])),
        };
      }
      if (request.method !== "PUT") throw new Error(`unexpected SDK wire method ${request.method}`);
      if (headers["if-none-match"] === "*" && current)
        return { response: httpError(412, "PreconditionFailed") };
      if (headers["if-match"] && (!current || headers["if-match"] !== current.httpHeaders.etag)) {
        return { response: httpError(412, "PreconditionFailed") };
      }
      const chunks = [];
      if (request.body && typeof request.body[Symbol.asyncIterator] === "function") {
        for await (const chunk of request.body) chunks.push(Buffer.from(chunk));
      } else if (request.body) chunks.push(Buffer.from(request.body));
      const bytes = Buffer.concat(chunks);
      const sha = checksum(bytes);
      assert.equal(headers["x-amz-checksum-sha256"], sha);
      const etag = `"${digest(bytes).slice(0, 32)}"`;
      const meta = Object.fromEntries(
        Object.entries(headers)
          .filter(([name]) => name.startsWith("x-amz-meta-"))
          .map(([name, value]) => [name.slice("x-amz-meta-".length), value]),
      );
      const httpHeaders = {
        etag,
        "content-length": String(bytes.length),
        "content-type": headers["content-type"],
        "content-encoding": headers["content-encoding"],
        "x-amz-checksum-sha256": sha,
        "x-amz-meta-diveday-sha256": meta["diveday-sha256"],
        "x-amz-meta-diveday-size": meta["diveday-size"],
        "x-amz-meta-diveday-pr-number": meta["diveday-pr-number"],
        ...(meta["diveday-publication-id"]
          ? {
              "x-amz-meta-diveday-publication-id": meta["diveday-publication-id"],
            }
          : {}),
      };
      if (meta["diveday-snapshot-version"]) {
        httpHeaders["x-amz-meta-diveday-snapshot-version"] = meta["diveday-snapshot-version"];
      }
      objects.set(`${bucket}/${key}`, { bytes, httpHeaders });
      return {
        response: httpResponse(200, { etag, "x-amz-checksum-sha256": sha }, Readable.from([])),
      };
    },
    destroy() {},
  };
  return { objects, requests, handler };
}

test("cross-owner marker is refused before any upload", async () => {
  const f = fixture();
  try {
    const foreign = mapFromFixture(f, { prNumber: "3180" });
    const s3 = fakeS3({ initial: foreign });
    await assert.rejects(publishBundle(args(f, s3)), /ownership mismatch/u);
    assert.equal(
      s3.events.some(([event]) => event === "PUT_START"),
      false,
    );
  } finally {
    f.cleanup();
  }
});

test("same-version mismatch fails closed after byte verification", async () => {
  const f = fixture();
  try {
    const initial = mapFromFixture(f);
    const key = `${BUCKET}/${COMMIT}/snapshots/${VERSION_1}/actual/capture.png`;
    const stored = initial.get(key);
    stored.bytes = Buffer.from(gzipSync("corrupt capture"));
    const { ChecksumSHA256: _checksum, ...rest } = stored.head;
    stored.head = { ...rest, ChecksumCRC64NVME: "crc64-only" };
    const s3 = fakeS3({ initial });
    await assert.rejects(publishBundle(args(f, s3)), /provenance mismatch/u);
    assert.equal(
      s3.events.some(([event]) => event === "PUT_START"),
      false,
    );
    assert.ok(s3.events.some(([event, requestedKey]) => event === "GET" && requestedKey === key));
  } finally {
    f.cleanup();
  }
});

test("markerless partial version with a mismatched existing object is not overwritten", async () => {
  const f = fixture();
  try {
    const initial = mapFromFixture(f);
    initial.delete(`${BUCKET}/${COMMIT}/out.json`);
    const key = `${BUCKET}/${COMMIT}/snapshots/${VERSION_1}/actual/capture.png`;
    const stored = initial.get(key);
    stored.bytes = gzipSync("stale partial");
    const { ChecksumSHA256: _checksum, ...rest } = stored.head;
    stored.head = { ...rest, ChecksumCRC64NVME: "crc64-only" };
    const s3 = fakeS3({ initial });
    await assert.rejects(publishBundle(args(f, s3)), /immutable snapshot provenance mismatch/u);
    assert.equal(
      s3.events.some(([event, requestedKey]) => event === "PUT_START" && requestedKey === key),
      true,
    );
    assert.equal(
      s3.events.some(([event, requestedKey]) => event === "PUT_DONE" && requestedKey === key),
      false,
    );
    assert.equal(s3.objects.has(`${BUCKET}/${COMMIT}/out.json`), false);
  } finally {
    f.cleanup();
  }
});

test("absent-marker 412 is accepted only when the winning marker selects this exact bundle", async () => {
  const f = fixture();
  const competitor = mapFromFixture(f).get(`${BUCKET}/${COMMIT}/out.json`);
  try {
    const s3 = fakeS3({
      onPut: async ({ key, objects }) => {
        if (key === `${BUCKET}/${COMMIT}/out.json` && !objects.has(key))
          objects.set(key, competitor);
      },
    });
    const result = await publishBundle(args(f, s3));
    assert.equal(result.status, "provenance-verified");
    assert.equal(
      s3.events.filter(
        ([event, key]) => event === "PUT_START" && key === `${BUCKET}/${COMMIT}/out.json`,
      ).length,
      1,
    );
  } finally {
    f.cleanup();
  }
});

test.each(invalidBundleCases)(
  "bundle validation rejects $name before S3 is called",
  async (item) => {
    const f = fixture();
    try {
      const manifest = readFileSync(path.join(f.bundle, "manifest.tsv"), "utf8");
      writeFileSync(path.join(f.bundle, "manifest.tsv"), item.edit(manifest));
      const s3 = fakeS3();
      await assert.rejects(publishBundle(args(f, s3)));
      assert.equal(s3.events.length, 0);
    } finally {
      f.cleanup();
    }
  },
);

test("request timeout and caller cancellation abort the S3 call", async () => {
  const f = fixture();
  try {
    const hanging = fakeS3({ hangHeadKey: `${BUCKET}/${COMMIT}/out.json` });
    await assert.rejects(
      publishBundle(args(f, hanging, { requestTimeoutMs: 10 })),
      /timed out|abort/i,
    );

    const controller = new AbortController();
    controller.abort(new Error("caller cancelled"));
    const cancelled = fakeS3();
    await assert.rejects(
      publishBundle(args(f, cancelled, { signal: controller.signal })),
      /caller cancelled/u,
    );
    assert.equal(cancelled.events.length, 0);
  } finally {
    f.cleanup();
  }
});

test("cancellation during bundle preflight sends no S3 requests", async () => {
  const f = fixture();
  try {
    const s3 = fakeS3();
    const controller = new AbortController();
    await assert.rejects(
      publishBundle(
        args(f, s3, {
          signal: controller.signal,
          onEvent: (event) => {
            if (event === "preflight-chunk")
              controller.abort(new Error("cancelled during preflight"));
          },
        }),
      ),
      /cancelled during preflight/u,
    );
    assert.equal(s3.events.length, 0);
  } finally {
    f.cleanup();
  }
});

test("a hanging checksum fallback body is destroyed when its request deadline expires", async () => {
  const f = fixture();
  try {
    const initial = mapFromFixture(f, { checksumPresent: false });
    const key = `${BUCKET}/${COMMIT}/snapshots/${VERSION_1}/actual/capture.png`;
    const s3 = fakeS3({ initial, hangGetKey: key });
    await assert.rejects(publishBundle(args(f, s3, { requestTimeoutMs: 10 })), /timed out|abort/i);
    assert.ok(s3.events.some(([event, requestedKey]) => event === "GET" && requestedKey === key));
  } finally {
    f.cleanup();
  }
});

test("versioned report directory metadata must agree with the supplied version", async () => {
  const f = fixture();
  try {
    const reportEntry = f.entries.find((entry) => entry.key === "out.json");
    const report = JSON.parse(reportEntry.bytes.toString("utf8"));
    report.actualDir = "actual";
    reportEntry.bytes = Buffer.from(JSON.stringify(report));
    reportEntry.gz = gzipSync(reportEntry.bytes, { level: 9, mtime: 0 });
    writeFileSync(path.join(f.bundle, "payload", "out.json.gz"), reportEntry.gz);
    const s3 = fakeS3();
    await assert.rejects(
      publishBundle(args(f, s3)),
      /does not describe the requested snapshot version/u,
    );
    assert.equal(s3.events.length, 0);
  } finally {
    f.cleanup();
  }
});

test("locked AWS SDK signs conditional writes and If-Match checksum reads on the wire", async () => {
  const old = fixture({ version: VERSION_1 });
  const current = fixture({ version: VERSION_2, capture: "capture two" });
  const transport = sdkTransport();
  const client = new S3Client({
    region: "us-east-1",
    endpoint: "http://s3.test",
    forcePathStyle: true,
    credentials: { accessKeyId: "test-access", secretAccessKey: "test-secret" },
    requestHandler: transport.handler,
    maxAttempts: 1,
  });
  const commands = { HeadObjectCommand, GetObjectCommand, PutObjectCommand };
  try {
    await publishBundle(args(old, client, { commands }));
    const originalMarkerEtag = transport.objects.get(`${BUCKET}/${COMMIT}/out.json`).httpHeaders
      .etag;
    await publishBundle(args(current, client, { commands, snapshotVersion: VERSION_2 }));
    const markerRequests = transport.requests.filter(
      (request) => request.method === "PUT" && request.key === `${COMMIT}/out.json`,
    );
    assert.equal(markerRequests[0].headers["if-none-match"], "*");
    assert.equal(markerRequests[1].headers["if-match"], originalMarkerEtag);
    assert.ok(
      transport.requests
        .filter((request) => request.method === "PUT")
        .every((request) => request.headers["x-amz-checksum-sha256"]),
    );

    for (const [_key, value] of transport.objects) {
      delete value.httpHeaders["x-amz-checksum-sha256"];
    }
    transport.requests.length = 0;
    const retry = await publishBundle(
      args(current, client, { commands, snapshotVersion: VERSION_2 }),
    );
    assert.equal(retry.status, "provenance-verified");
    assert.equal(
      transport.requests.filter((request) => request.method === "GET").length,
      current.entries.length,
    );
    assert.ok(
      transport.requests
        .filter((request) => request.method === "GET")
        .every((request) => request.headers["if-match"]),
    );
    assert.ok(
      transport.requests
        .filter((request) => request.method === "HEAD")
        .every((request) => request.headers["x-amz-checksum-mode"] === "ENABLED"),
    );
  } finally {
    client.destroy();
    old.cleanup();
    current.cleanup();
  }
});
