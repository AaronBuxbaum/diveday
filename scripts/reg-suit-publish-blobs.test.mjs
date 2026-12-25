// Content-addressed images: uploaded once, reused by reference, refreshed near the bucket's expiry.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import {
  args,
  BUCKET,
  digest,
  fakeS3,
  PR,
  VERSION_1,
  VERSION_2,
  VERSION_3,
} from "./reg-suit-publish.fixtures.mjs";
import { publishBundle } from "./reg-suit-publish-bundle.mjs";

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A main-style bundle: each actual PNG is a content-addressed blob, none sits under the commit. */
function blobFixture({ version, publicationId, images, forgeBlobName = false }) {
  const root = mkdtempSync(path.join(os.tmpdir(), "diveday-blob-publisher-"));
  const bundle = path.join(root, "bundle");
  const payload = path.join(bundle, "payload");
  mkdirSync(payload, { recursive: true });
  const names = Object.keys(images);
  const blobs = {};
  const entries = [];
  for (const name of names) {
    const bytes = Buffer.concat([PNG_HEAD, Buffer.from(images[name])]);
    const hash = digest(bytes);
    blobs[name] = hash;
    const key = forgeBlobName ? `blobs/${"f".repeat(64)}.png` : `blobs/${hash}.png`;
    if (!entries.some((entry) => entry.key === key)) {
      entries.push({ key, contentType: "image/png", bytes });
    }
  }
  const report = (directories) =>
    Buffer.from(
      JSON.stringify({
        ...directories,
        snapshotVersion: version,
        publicationId,
        actualItems: names,
        actualBlobs: blobs,
      }),
    );
  entries.push(
    {
      key: `snapshots/${version}/index.html`,
      contentType: "text/html",
      bytes: Buffer.from("x"),
    },
    {
      key: `snapshots/${version}/out.json`,
      contentType: "application/json",
      bytes: report({
        actualDir: "actual",
        expectedDir: "expected",
        diffDir: "diff",
      }),
    },
    {
      key: "out.json",
      contentType: "application/json",
      bytes: report({
        actualDir: `snapshots/${version}/actual`,
        expectedDir: `snapshots/${version}/expected`,
        diffDir: `snapshots/${version}/diff`,
      }),
    },
  );
  for (const entry of entries) {
    entry.gz = gzipSync(entry.bytes, { level: 9, mtime: 0 });
    const file = path.join(payload, `${entry.key}.gz`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, entry.gz);
  }
  writeFileSync(
    path.join(bundle, "manifest.tsv"),
    `${entries.map((entry) => `${entry.key}\t${entry.contentType}`).join("\n")}\n`,
  );
  return {
    bundle,
    entries,
    blobs,
    publicationId,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** The same bundle, with the named images turned into payload-less references. */
function withReferences(f, names) {
  const manifest = path.join(f.bundle, "manifest.tsv");
  const lines = readFileSync(manifest, "utf8").split("\n").filter(Boolean);
  const hashes = new Set(names.map((name) => f.blobs[name]));
  const next = lines.map((line) => {
    const [key] = line.split("\t");
    const hash = /^blobs\/([0-9a-f]{64})\.png$/u.exec(key)?.[1];
    if (!hash || !hashes.has(hash)) return line;
    rmSync(path.join(f.bundle, "payload", `${key}.gz`));
    return `${line}\tref`;
  });
  writeFileSync(manifest, `${next.join("\n")}\n`);
}

test("a content-addressed image lands once at the bucket root and never under the commit", async () => {
  const f = blobFixture({
    version: VERSION_1,
    publicationId: "4101-1",
    images: { "one.png": "pixels", "two.png": "pixels", "three.png": "other" },
  });
  try {
    const s3 = fakeS3();
    const result = await publishBundle(args(f, s3, { prNumber: "" }));
    expect(result.status).toBe("published");
    const blobKeys = [...s3.objects.keys()].filter((key) => key.startsWith(`${BUCKET}/blobs/`));
    expect(blobKeys.length, "two names share one image, so two blobs").toBe(2);
    expect(![...s3.objects.keys()].some((key) => key.includes("/actual/"))).toBeTruthy();
    expect(s3.objects.get(blobKeys[0]).head.Metadata["diveday-blob-sha256"]).toBe(
      blobKeys[0].match(/blobs\/([0-9a-f]{64})\.png/u)[1],
    );
  } finally {
    f.cleanup();
  }
});

test("a later publish skips blobs that exist and rewrites ones near the bucket's expiry", async () => {
  const images = { "one.png": "pixels", "two.png": "second" };
  const first = blobFixture({
    version: VERSION_1,
    publicationId: "4101-1",
    images,
  });
  const next = blobFixture({
    version: VERSION_2,
    publicationId: "4102-1",
    images,
  });
  try {
    const s3 = fakeS3();
    await publishBundle(args(first, s3, { prNumber: "" }));
    const blobKeys = [...s3.objects.keys()].filter((key) => key.startsWith(`${BUCKET}/blobs/`));
    for (const key of blobKeys) s3.objects.get(key).head.LastModified = new Date();
    s3.events.length = 0;
    await publishBundle(
      args(next, s3, {
        prNumber: "",
        actualKey: "e".repeat(40),
        snapshotVersion: VERSION_2,
      }),
    );
    const blobPuts = () =>
      s3.events.filter(([event, key]) => event === "PUT_START" && key.includes("/blobs/"));
    expect(blobPuts().length, "recent, intact blobs are not uploaded again").toBe(0);

    s3.objects.get(blobKeys[0]).head.LastModified = new Date(Date.now() - 15 * 86_400_000);
    const third = blobFixture({
      version: VERSION_3,
      publicationId: "4103-1",
      images,
    });
    try {
      s3.events.length = 0;
      await publishBundle(
        args(third, s3, {
          prNumber: "",
          actualKey: "d".repeat(40),
          snapshotVersion: VERSION_3,
        }),
      );
      expect(
        blobPuts().map(([, key]) => key),
        "only the stale blob is rewritten",
      ).toStrictEqual([blobKeys[0]]);
    } finally {
      third.cleanup();
    }
  } finally {
    first.cleanup();
    next.cleanup();
  }
});

test("a blob whose bytes do not match its content address is refused before any upload", async () => {
  const f = blobFixture({
    version: VERSION_1,
    publicationId: "4101-1",
    images: { "one.png": "pixels" },
    forgeBlobName: true,
  });
  try {
    const s3 = fakeS3();
    await expect(publishBundle(args(f, s3, { prNumber: "" }))).rejects.toThrow(/content address/u);
    expect(s3.events.filter(([event]) => event === "PUT_START").length).toBe(0);
  } finally {
    f.cleanup();
  }
});

test("a referenced blob already in the bucket is confirmed, not uploaded", async () => {
  const images = { "one.png": "pixels", "two.png": "second" };
  const first = blobFixture({ version: VERSION_1, publicationId: "4101-1", images });
  const next = blobFixture({ version: VERSION_2, publicationId: "4102-1", images });
  try {
    const s3 = fakeS3();
    await publishBundle(args(first, s3, { prNumber: "" }));
    for (const [key, stored] of s3.objects) {
      if (key.includes("/blobs/")) stored.head.LastModified = new Date();
    }
    withReferences(next, ["one.png", "two.png"]);
    s3.events.length = 0;
    const result = await publishBundle(
      args(next, s3, { prNumber: "", actualKey: "e".repeat(40), snapshotVersion: VERSION_2 }),
    );
    expect(result.status).toBe("published");
    expect(
      !s3.events.some(([event, key]) => event === "PUT_START" && key.includes("/blobs/")),
    ).toBeTruthy();
    expect(!s3.events.some(([event]) => event === "COPY")).toBeTruthy();
  } finally {
    first.cleanup();
    next.cleanup();
  }
});

test("a referenced blob near the bucket's expiry is refreshed from itself, with no upload", async () => {
  const images = { "one.png": "pixels" };
  const first = blobFixture({ version: VERSION_1, publicationId: "4101-1", images });
  const next = blobFixture({ version: VERSION_2, publicationId: "4102-1", images });
  try {
    const s3 = fakeS3();
    await publishBundle(args(first, s3, { prNumber: "" }));
    const [blobKey] = [...s3.objects.keys()].filter((key) => key.includes("/blobs/"));
    s3.objects.get(blobKey).head.LastModified = new Date(Date.now() - 15 * 86_400_000);
    withReferences(next, ["one.png"]);
    s3.events.length = 0;
    await publishBundle(
      args(next, s3, { prNumber: "", actualKey: "e".repeat(40), snapshotVersion: VERSION_2 }),
    );
    expect(s3.events.filter(([event]) => event === "COPY").map(([, key]) => key)).toStrictEqual([
      blobKey,
    ]);
    expect(
      !s3.events.some(([event, key]) => event === "PUT_START" && key.includes("/blobs/")),
    ).toBeTruthy();
    expect(Date.now() - s3.objects.get(blobKey).head.LastModified.getTime() < 60_000).toBeTruthy();
  } finally {
    first.cleanup();
    next.cleanup();
  }
});

test("a referenced blob that is missing or foreign fails before the marker is published", async () => {
  const images = { "one.png": "pixels" };
  const seed = blobFixture({ version: VERSION_1, publicationId: "4101-1", images });
  const next = blobFixture({ version: VERSION_2, publicationId: "4102-1", images });
  try {
    withReferences(next, ["one.png"]);
    const nextArgs = (s3) =>
      args(next, s3, { prNumber: "", actualKey: "e".repeat(40), snapshotVersion: VERSION_2 });

    const empty = fakeS3();
    await expect(publishBundle(nextArgs(empty))).rejects.toThrow(/referenced blob is missing/u);
    expect(![...empty.objects.keys()].some((key) => key.endsWith("/out.json"))).toBeTruthy();

    const foreign = fakeS3();
    await publishBundle(args(seed, foreign, { prNumber: "" }));
    const [blobKey] = [...foreign.objects.keys()].filter((key) => key.includes("/blobs/"));
    foreign.objects.get(blobKey).head.Metadata["diveday-blob-sha256"] = "0".repeat(64);
    await expect(publishBundle(nextArgs(foreign))).rejects.toThrow(/provenance/u);
    expect(
      ![...foreign.objects.keys()].some((key) => key.startsWith(`${BUCKET}/${"e".repeat(40)}/`)),
    ).toBeTruthy();
  } finally {
    seed.cleanup();
    next.cleanup();
  }
});

test("a reference must be a blob, and nothing else may take a third field", async () => {
  const f = blobFixture({
    version: VERSION_1,
    publicationId: "4101-1",
    images: { "one.png": "x" },
  });
  try {
    const manifest = path.join(f.bundle, "manifest.tsv");
    const original = readFileSync(manifest, "utf8");
    for (const [from, to] of [
      [
        `snapshots/${VERSION_1}/index.html\ttext/html`,
        `snapshots/${VERSION_1}/index.html\ttext/html\tref`,
      ],
      [
        `snapshots/${VERSION_1}/index.html\ttext/html`,
        `snapshots/${VERSION_1}/index.html\ttext/html\tmaybe`,
      ],
    ]) {
      writeFileSync(manifest, original.replace(from, to));
      await expect(publishBundle(args(f, fakeS3(), { prNumber: "" }))).rejects.toThrow(
        /only a blob can be a reference|malformed publisher manifest/u,
      );
    }
  } finally {
    f.cleanup();
  }
});

test("a pull request bundle may not publish a blob", async () => {
  const f = blobFixture({
    version: VERSION_1,
    publicationId: "4101-1",
    images: { "one.png": "x" },
  });
  try {
    await expect(publishBundle(args(f, fakeS3(), { prNumber: PR }))).rejects.toThrow(
      /pull request cannot publish a blob/u,
    );
  } finally {
    f.cleanup();
  }
});

test("a stale referenced blob whose body is not its address is not refreshed", async () => {
  const images = { "one.png": "pixels" };
  const first = blobFixture({ version: VERSION_1, publicationId: "4101-1", images });
  const next = blobFixture({ version: VERSION_2, publicationId: "4102-1", images });
  try {
    const s3 = fakeS3();
    await publishBundle(args(first, s3, { prNumber: "" }));
    const [blobKey] = [...s3.objects.keys()].filter((key) => key.includes("/blobs/"));
    const stored = s3.objects.get(blobKey);
    stored.head.LastModified = new Date(Date.now() - 15 * 86_400_000);
    stored.bytes = gzipSync(Buffer.concat([PNG_HEAD, Buffer.from("forged")]));
    withReferences(next, ["one.png"]);
    s3.events.length = 0;
    await expect(
      publishBundle(
        args(next, s3, { prNumber: "", actualKey: "e".repeat(40), snapshotVersion: VERSION_2 }),
      ),
    ).rejects.toThrow(/content address/u);
    expect(!s3.events.some(([event]) => event === "COPY")).toBeTruthy();
  } finally {
    first.cleanup();
    next.cleanup();
  }
});
