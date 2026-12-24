import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { test } from "vitest";
import {
  args,
  BUCKET,
  COMMIT,
  digest,
  fakeS3,
  fixture,
  mapFromFixture,
  PR,
  storedObject,
  VERSION_1,
  VERSION_2,
  VERSION_3,
} from "./reg-suit-publish.fixtures.mjs";
import { publishBundle } from "./reg-suit-publish-bundle.mjs";

test("publishes versioned objects with bounded workers and the root marker last", async () => {
  const f = fixture({ count: 40, detector: true, worker: true });
  try {
    const s3 = fakeS3();
    const result = await publishBundle(args(f, s3));
    assert.deepEqual(result, { status: "published", count: f.entries.length });
    assert.ok(s3.maxActive <= 32 && s3.maxActive > 1);
    assert.ok(s3.objects.has(`${BUCKET}/${COMMIT}/snapshots/${VERSION_1}/worker.js`));
    const markerStart = s3.events.findIndex(
      ([event, key]) => event === "PUT_START" && key === `${BUCKET}/${COMMIT}/out.json`,
    );
    assert.ok(markerStart > 0);
    const completedBeforeMarker = new Set(
      s3.events
        .slice(0, markerStart)
        .filter(([event]) => event === "PUT_DONE")
        .map(([, key]) => key),
    );
    for (const entry of f.entries.filter((item) => item.key !== "out.json")) {
      assert.ok(
        completedBeforeMarker.has(`${BUCKET}/${COMMIT}/${entry.key}`),
        `${entry.key} must finish before out.json`,
      );
    }
    const markerDone = s3.events.findIndex(
      ([event, key]) => event === "PUT_DONE" && key === `${BUCKET}/${COMMIT}/out.json`,
    );
    assert.equal(markerDone, s3.events.length - 1);
    assert.ok(
      s3.events
        .filter(([event]) => event === "PUT_DONE")
        .every(
          ([, key]) =>
            key.startsWith(`${BUCKET}/${COMMIT}/snapshots/${VERSION_1}/`) ||
            key === `${BUCKET}/${COMMIT}/index.html` ||
            key === `${BUCKET}/${COMMIT}/detector.wasm` ||
            key === `${BUCKET}/${COMMIT}/out.json`,
        ),
    );
    assert.equal(
      s3.objects.get(`${BUCKET}/${COMMIT}/out.json`).head.Metadata["diveday-snapshot-version"],
      VERSION_1,
    );
  } finally {
    f.cleanup();
  }
});

test("publishes a 3,482-object inventory through at most 32 active SDK requests", async () => {
  const f = fixture({ count: 1160 });
  try {
    const omitted = f.entries.find((entry) => entry.key.includes("/diff/"));
    f.entries.splice(f.entries.indexOf(omitted), 1);
    rmSync(path.join(f.bundle, "payload", `${omitted.key}.gz`));
    writeFileSync(
      path.join(f.bundle, "manifest.tsv"),
      `${f.entries.map((entry) => `${entry.key}\t${entry.contentType}`).join("\n")}\n`,
    );
    assert.equal(f.entries.length, 3482);
    const s3 = fakeS3();
    const result = await publishBundle(args(f, s3));
    assert.equal(result.count, 3482);
    assert.ok(s3.maxActive <= 32 && s3.maxActive > 1);
    assert.equal(s3.events.filter(([event]) => event === "PUT_DONE").length, 3482);
    assert.equal(s3.events.at(-1)[1], `${BUCKET}/${COMMIT}/out.json`);
  } finally {
    f.cleanup();
  }
});

test("same-version retries cryptographically verify CRC-only legacy object checksums", async () => {
  const f = fixture();
  try {
    const first = fakeS3();
    await publishBundle(args(f, first));
    for (const object of first.objects.values()) {
      const { ChecksumSHA256: _discard, ...rest } = object.head;
      object.head = { ...rest, ChecksumCRC64NVME: "crc64-only" };
    }
    first.events.length = 0;
    const result = await publishBundle(args(f, first));
    assert.equal(result.status, "provenance-verified");
    assert.equal(first.events.filter(([event]) => event === "PUT_START").length, 0);
    assert.equal(first.events.filter(([event]) => event === "GET").length, f.entries.length);
    assert.ok(first.events.filter(([event]) => event === "GET").every(([, , etag]) => etag));
  } finally {
    f.cleanup();
  }
});

test.each(["absent", "none"])(
  "main-owner same-version retries accept %s PR ownership metadata",
  async (representation) => {
    const f = fixture();
    try {
      const initial = mapFromFixture(f, { prNumber: "" });
      for (const object of initial.values()) {
        if (representation === "absent") delete object.head.Metadata["diveday-pr-number"];
        else object.head.Metadata["diveday-pr-number"] = "None";
      }
      const s3 = fakeS3({ initial });
      await assert.doesNotReject(
        publishBundle(args(f, s3, { prNumber: "" })),
        `same-version main retry should accept ${representation} owner metadata`,
      );
    } finally {
      f.cleanup();
    }
  },
);

test("main publication omits pull-request ownership metadata", async () => {
  const f = fixture();
  try {
    const s3 = fakeS3();
    await publishBundle(args(f, s3, { prNumber: "" }));
    for (const object of s3.objects.values()) {
      assert.equal(object.head.Metadata["diveday-pr-number"], undefined);
    }
  } finally {
    f.cleanup();
  }
});

test("a changed same-owner version replaces only the root marker after all new assets", async () => {
  const old = fixture({ version: VERSION_1 });
  const current = fixture({ version: VERSION_2, capture: "capture two" });
  try {
    const s3 = fakeS3();
    await publishBundle(args(old, s3));
    const prior = new Map(
      [...s3.objects].map(([key, value]) => [
        key,
        { bytes: Buffer.from(value.bytes), head: structuredClone(value.head) },
      ]),
    );
    s3.events.length = 0;
    const result = await publishBundle(args(current, s3, { snapshotVersion: VERSION_2 }));
    assert.equal(result.status, "replaced");
    assert.ok(
      s3.events.some(
        ([event, key, condition]) =>
          event === "PUT_DONE" &&
          key === `${BUCKET}/${COMMIT}/out.json` &&
          condition === prior.get(`${BUCKET}/${COMMIT}/out.json`).head.ETag,
      ),
    );
    for (const [key, value] of prior) {
      if (key.includes(`/snapshots/${VERSION_1}/`) || key.endsWith("/index.html")) {
        assert.deepEqual(s3.objects.get(key), value);
      }
    }
    const marker = s3.events.findIndex(
      ([event, key]) => event === "PUT_START" && key === `${BUCKET}/${COMMIT}/out.json`,
    );
    assert.ok(
      s3.events
        .slice(0, marker)
        .some(([event, key]) => event === "PUT_DONE" && key.includes(`/snapshots/${VERSION_2}/`)),
    );
    assert.equal(
      s3.objects.get(`${BUCKET}/${COMMIT}/out.json`).head.Metadata["diveday-snapshot-version"],
      VERSION_2,
    );
  } finally {
    old.cleanup();
    current.cleanup();
  }
});

test("a same-owner legacy marker is replaced without touching legacy flat assets", async () => {
  const f = fixture();
  try {
    const legacy = storedObject({
      key: `${COMMIT}/out.json`,
      bytes: gzipSync(
        JSON.stringify({
          actualDir: "actual",
          expectedDir: "expected",
          diffDir: "diff",
          actualItems: ["capture.png"],
        }),
      ),
      contentType: "application/json",
      prNumber: PR,
    });
    legacy.head.Metadata["diveday-size"] = String(legacy.bytes.length);
    legacy.head.Metadata["diveday-sha256"] = digest(legacy.bytes);
    const flatKey = `${BUCKET}/${COMMIT}/actual/capture.png`;
    const initial = new Map([
      [`${BUCKET}/${COMMIT}/out.json`, legacy],
      [
        flatKey,
        storedObject({
          key: flatKey,
          bytes: gzipSync("legacy image"),
          contentType: "image/png",
        }),
      ],
      [
        `${BUCKET}/${COMMIT}/index.html`,
        storedObject({
          key: `${COMMIT}/index.html`,
          bytes: f.entries.find((entry) => entry.key.endsWith("/index.html")).gz,
          contentType: "text/html",
        }),
      ],
    ]);
    const s3 = fakeS3({ initial });
    const result = await publishBundle(args(f, s3));
    assert.equal(result.status, "replaced");
    assert.equal(s3.objects.get(flatKey).bytes.toString(), gzipSync("legacy image").toString());
    assert.equal(
      s3.objects.get(`${BUCKET}/${COMMIT}/out.json`).head.Metadata["diveday-snapshot-version"],
      VERSION_1,
    );
  } finally {
    f.cleanup();
  }
});

test("409 conditional conflict retries once and exact 412 content is verified", async () => {
  const f = fixture();
  try {
    const key = `${BUCKET}/${COMMIT}/snapshots/${VERSION_1}/actual/capture.png`;
    const s3 = fakeS3({ conflictOnceKey: key });
    const result = await publishBundle(args(f, s3));
    assert.equal(result.status, "published");
    assert.equal(
      s3.events.filter(([event, requestedKey]) => event === "PUT_START" && requestedKey === key)
        .length,
      2,
    );
    assert.ok(
      s3.events.some(([event, requestedKey]) => event === "REMOTE_PUT" && requestedKey === key),
    );
    assert.ok(s3.events.some(([event, requestedKey]) => event === "HEAD" && requestedKey === key));
    assert.equal(s3.events.at(-1)[1], `${BUCKET}/${COMMIT}/out.json`);
  } finally {
    f.cleanup();
  }
});

test("marker compare-and-swap loss fails closed and preserves the concurrent marker", async () => {
  const old = fixture({ version: VERSION_1 });
  const current = fixture({ version: VERSION_2, capture: "capture two" });
  try {
    const s3 = fakeS3();
    await publishBundle(args(old, s3));
    const oldMarker = s3.objects.get(`${BUCKET}/${COMMIT}/out.json`);
    const competitor = storedObject({
      key: `${COMMIT}/out.json`,
      bytes: gzipSync(
        JSON.stringify({
          actualDir: `snapshots/${VERSION_3}/actual`,
          expectedDir: `snapshots/${VERSION_3}/expected`,
          diffDir: `snapshots/${VERSION_3}/diff`,
          snapshotVersion: VERSION_3,
          publicationId: "4102-1",
          actualItems: ["capture.png"],
        }),
      ),
      contentType: "application/json",
      snapshotVersion: VERSION_3,
      metadataOverrides: { "diveday-publication-id": "4102-1" },
    });
    const s3Race = fakeS3({
      initial: s3.objects,
      onPut: async ({ key, objects }) => {
        if (
          key === `${BUCKET}/${COMMIT}/out.json` &&
          objects.get(key).head.ETag === oldMarker.head.ETag
        ) {
          objects.set(key, competitor);
        }
      },
    });
    const result = await publishBundle(args(current, s3Race, { snapshotVersion: VERSION_2 }));
    assert.equal(result.status, "superseded");
    assert.equal(
      s3Race.objects.get(`${BUCKET}/${COMMIT}/out.json`).head.Metadata["diveday-snapshot-version"],
      VERSION_3,
    );
    assert.equal(
      s3Race.events.filter(
        ([event, key]) => event === "PUT_START" && key === `${BUCKET}/${COMMIT}/out.json`,
      ).length,
      1,
    );
    assert.equal(
      s3Race.events.find(
        ([event, key]) => event === "PUT_START" && key === `${BUCKET}/${COMMIT}/out.json`,
      )[2],
      oldMarker.head.ETag,
    );
  } finally {
    old.cleanup();
    current.cleanup();
  }
});
