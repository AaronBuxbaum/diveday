import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bankCounts,
  liveAbsorbed,
  RATCHETS_PATH,
  ratchetFlags,
  readCounts,
  readRatchet,
  writeRatchet,
} from "./ratchet.mjs";

async function repo(ratchets) {
  const root = await mkdtemp(path.join(tmpdir(), "diveday-ratchet-"));
  if (ratchets !== undefined) {
    await mkdir(path.join(root, "scripts"), { recursive: true });
    await writeFile(path.join(root, RATCHETS_PATH), `${JSON.stringify(ratchets, null, 2)}\n`);
  }
  return root;
}

const onDisk = async (root) => JSON.parse(await readFile(path.join(root, RATCHETS_PATH), "utf8"));

const bank = (root, overrides) =>
  bankCounts({
    root,
    guard: "copy",
    counts: {},
    allowed: {},
    exists: true,
    note: "copy note",
    refusal: "Extract the string instead",
    absorb: null,
    summary: (files, total) => `${files} files, ${total} strings`,
    ...overrides,
  });

let logs;
beforeEach(() => {
  logs = [];
  for (const level of ["log", "warn", "error"]) {
    vi.spyOn(console, level).mockImplementation((line) => logs.push(line));
  }
});
afterEach(() => vi.restoreAllMocks());

describe("ratchetFlags", () => {
  it("reads --write and the reason after --absorb", () => {
    expect(ratchetFlags(["node", "x.mjs"])).toEqual({ write: false, absorb: null });
    expect(ratchetFlags(["node", "x.mjs", "--write"])).toEqual({ write: true, absorb: null });
    expect(ratchetFlags(["node", "x.mjs", "--absorb", "merged #12"])).toEqual({
      write: false,
      absorb: "merged #12",
    });
  });

  it("reads a bare --absorb, or one followed by another flag, as an empty reason", () => {
    expect(ratchetFlags(["node", "x.mjs", "--absorb"]).absorb).toBe("");
    expect(ratchetFlags(["node", "x.mjs", "--absorb", "--report"]).absorb).toBe("");
  });
});

describe("readCounts", () => {
  it("reports a missing file or section as not yet set up", async () => {
    expect(await readCounts(await repo(), "copy")).toEqual({ counts: {}, exists: false });
    expect(await readCounts(await repo({ voice: {} }), "copy")).toEqual({
      counts: {},
      exists: false,
    });
  });

  it("leaves the // note and the absorb log out of the counts", async () => {
    const root = await repo({
      copy: { "//": "note", "//absorbed": [{ why: "x", files: {} }], "src/a.tsx": 2 },
    });
    expect(await readCounts(root, "copy")).toEqual({ counts: { "src/a.tsx": 2 }, exists: true });
  });
});

describe("writeRatchet", () => {
  it("replaces one section, keeps every other, and orders guards by name", async () => {
    const root = await repo({ "//": "old note", voice: { "//": "v" }, architecture: { a: 1 } });
    await writeRatchet(root, "copy", { "//": "c" });
    const all = await onDisk(root);
    expect(Object.keys(all)).toEqual(["//", "architecture", "copy", "voice"]);
    expect(all.voice).toEqual({ "//": "v" });
    expect(all.architecture).toEqual({ a: 1 });
    expect(await readRatchet(root, "copy")).toEqual({ "//": "c" });
  });
});

describe("liveAbsorbed", () => {
  it("drops rises a later fall paid back, including parallel branches' conflicting ones", () => {
    const absorbed = [
      { why: "branch a", files: { "x.test.ts": "1670 -> 1673", "y.ts": "10 -> 12" } },
      { why: "branch b", files: { "x.test.ts": "1672 -> 1675" } },
      { why: "still here", files: { "x.test.ts": "1560 -> 1565", "gone.ts": "1 -> 2" } },
    ];
    expect(liveAbsorbed(absorbed, { "x.test.ts": 1565, "y.ts": 12 })).toEqual([
      { why: "branch a", files: { "y.ts": "10 -> 12" } },
      { why: "still here", files: { "x.test.ts": "1560 -> 1565" } },
    ]);
  });

  it("keeps one copy of a record a merge replayed, and only the newest ten", () => {
    const merge = { why: "merge of main", files: { "x.ts": "1 -> 2" } };
    expect(liveAbsorbed([merge, { ...merge }, merge], { "x.ts": 2 })).toEqual([merge]);
    const many = Array.from({ length: 12 }, (_, i) => ({
      why: `r${i}`,
      files: { "x.ts": "1 -> 2" },
    }));
    const kept = liveAbsorbed(many, { "x.ts": 2 });
    expect(kept.map((entry) => entry.why)).toEqual(many.slice(2).map((entry) => entry.why));
  });

  it("leaves distinct records alone", () => {
    const absorbed = [
      { why: "a", files: { "x.ts": "1 -> 2" } },
      { why: "b", files: { "x.ts": "1 -> 2" } },
    ];
    expect(liveAbsorbed(absorbed, { "x.ts": 2 })).toEqual(absorbed);
  });
});

describe("bankCounts", () => {
  it("banks a fall, sorted, and accepts a list of hits as its length", async () => {
    const root = await repo({ copy: { "//": "copy note", "src/b.tsx": 3, "src/a.tsx": 1 } });
    const code = await bank(root, {
      counts: new Map([
        ["src/b.tsx", ["one", "two"]],
        ["src/a.tsx", 1],
      ]),
      allowed: { "src/a.tsx": 1, "src/b.tsx": 3 },
    });
    expect(code).toBe(0);
    expect((await onDisk(root)).copy).toEqual({
      "//": "copy note",
      "src/a.tsx": 1,
      "src/b.tsx": 2,
    });
    expect(logs).toContain("copy: baseline written — 2 files, 3 strings");
  });

  it("refuses a rise and leaves the file untouched", async () => {
    const before = { copy: { "//": "copy note", "src/a.tsx": 1 } };
    const root = await repo(before);
    const code = await bank(root, {
      counts: { "src/a.tsx": 2, "src/new.tsx": 1 },
      allowed: { "src/a.tsx": 1 },
    });
    expect(code).toBe(1);
    expect(await onDisk(root)).toEqual(before);
    expect(logs[0]).toBe("Refusing to write a baseline that grows. Extract the string instead:");
    expect(logs).toContain("- src/a.tsx: 1 → 2");
    expect(logs).toContain("- src/new.tsx: new file with 1");
  });

  it("names the script that banks the section in its --absorb hint", async () => {
    // The function-length section is banked by check-page-length.mjs, so a
    // hint spelled from the guard name sent sessions to a script that does not
    // exist (issue #2355).
    const root = await repo({ "function-length": { "//": "note", "src/a.ts": 1 } });
    const code = await bank(root, {
      guard: "function-length",
      script: "check-page-length",
      counts: { "src/a.ts": 2 },
      allowed: { "src/a.ts": 1 },
    });
    expect(code).toBe(1);
    expect(logs.at(-1)).toContain('node scripts/check-page-length.mjs --absorb "<why>"');
  });

  it("defaults the hint's script to check-<guard>", async () => {
    const root = await repo({ copy: { "//": "copy note", "src/a.tsx": 1 } });
    await bank(root, { counts: { "src/a.tsx": 2 }, allowed: { "src/a.tsx": 1 } });
    expect(logs.at(-1)).toContain('node scripts/check-copy.mjs --absorb "<why>"');
  });

  it("refuses an --absorb with no reason, because the reason is the point", async () => {
    const root = await repo({ copy: { "//": "copy note" } });
    const code = await bank(root, { counts: { "src/a.tsx": 1 }, absorb: "" });
    expect(code).toBe(1);
    expect((await onDisk(root)).copy).toEqual({ "//": "copy note" });
  });

  it("absorbs a rise with its reason, appended to the section's log", async () => {
    const root = await repo({
      copy: {
        "//": "copy note",
        "//absorbed": [{ why: "earlier", files: { "src/a.tsx": "0 -> 1" } }],
        "src/a.tsx": 1,
      },
    });
    const code = await bank(root, {
      counts: { "src/a.tsx": 2 },
      allowed: { "src/a.tsx": 1 },
      absorb: "merged #42, which predates the check",
    });
    expect(code).toBe(0);
    expect((await onDisk(root)).copy).toEqual({
      "//": "copy note",
      "//absorbed": [
        { why: "earlier", files: { "src/a.tsx": "0 -> 1" } },
        { why: "merged #42, which predates the check", files: { "src/a.tsx": "1 -> 2" } },
      ],
      "src/a.tsx": 2,
    });
  });

  it("writes any counts on the first run, before the section exists", async () => {
    const root = await repo({ voice: { "//": "v" } });
    const code = await bank(root, { counts: { "src/a.tsx": 4 }, exists: false });
    expect(code).toBe(0);
    expect(await onDisk(root)).toEqual({
      "//": expect.any(String),
      copy: { "//": "copy note", "src/a.tsx": 4 },
      voice: { "//": "v" },
    });
  });
});
