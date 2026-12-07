import { describe, expect, it } from "vitest";

import {
  checkRepoRecord,
  checkRepoSummary,
  foldRefusals,
  guardDocLine,
  staleGuards,
} from "./repo-check-report.mjs";

const results = [
  { label: "tokens", scriptFile: "check-tokens.mjs", code: 0, stdout: "ok", stderr: "" },
  {
    label: "voice",
    scriptFile: "check-voice.mjs",
    code: 1,
    stdout: "",
    stderr: "src/a.tsx:3 says 'utilize'\nmore",
  },
];

describe("what check:repo leaves on CI", () => {
  it("names each failing guard with its first line", () => {
    expect(checkRepoSummary(results)).toBe(
      "### check:repo: 1 of 2 guards failed\n\n- `voice` (check-voice.mjs): src/a.tsx:3 says 'utilize'\n",
    );
    expect(checkRepoSummary(results.slice(0, 1))).toBe("check:repo: all 1 guards passed.\n");
  });

  it("records every guard as passed or failed, for a catch rate across runs", () => {
    expect(
      checkRepoRecord(results, { sha: "abc", ref: "main", at: new Date("2026-10-14T00:00:00Z") }),
    ).toEqual({
      sha: "abc",
      ref: "main",
      at: "2026-10-14T00:00:00.000Z",
      failed: ["voice"],
      passed: ["tokens"],
    });
  });
});

describe("guardDocLine", () => {
  it("points a failing guard at its own write-up", () => {
    expect(guardDocLine("voice", (doc) => doc === "docs/agents/repo-checks/voice.md")).toBe(
      "why: docs/agents/repo-checks/voice.md",
    );
  });

  it("says nothing for a guard whose message is the whole story", () => {
    expect(guardDocLine("tokens", () => false)).toBe("");
  });
});

describe("the refusal ledger", () => {
  const records = [
    { at: "2026-09-01T10:00:00Z", failed: ["voice"], passed: ["tokens", "gone"] },
    { at: "2026-08-01T10:00:00Z", failed: [], passed: ["tokens", "voice"] },
    { at: "2026-11-30T10:00:00Z", failed: ["voice", "gone"], passed: ["tokens", "fresh"] },
  ];

  it("keeps each guard's first run, last refusal and refusal count", () => {
    expect(foldRefusals({}, records, ["tokens", "voice", "fresh"], "2026-11-30T10:00:05Z")).toEqual(
      {
        scannedThrough: "2026-11-30T10:00:05Z",
        guards: {
          fresh: { firstSeen: "2026-11-30", lastRefused: null, refusals: 0 },
          tokens: { firstSeen: "2026-08-01", lastRefused: null, refusals: 0 },
          voice: { firstSeen: "2026-08-01", lastRefused: "2026-11-30", refusals: 2 },
        },
      },
    );
  });

  it("adds to an existing ledger and drops a guard that was deleted", () => {
    const ledger = {
      scannedThrough: "2026-07-01T00:00:00Z",
      guards: {
        gone: { firstSeen: "2026-06-01", lastRefused: "2026-06-02", refusals: 4 },
        voice: { firstSeen: "2026-06-01", lastRefused: "2026-06-02", refusals: 3 },
      },
    };
    const folded = foldRefusals(ledger, records.slice(0, 1), ["voice"]);
    expect(folded).toEqual({
      scannedThrough: "2026-07-01T00:00:00Z",
      guards: { voice: { firstSeen: "2026-06-01", lastRefused: "2026-09-01", refusals: 4 } },
    });
    expect(ledger.guards.voice.refusals).toBe(3);
  });

  it("lists the guards with no refusal inside the window, oldest first", () => {
    const ledger = {
      guards: {
        quiet: { firstSeen: "2026-01-01", lastRefused: null, refusals: 0 },
        lapsed: { firstSeen: "2026-01-01", lastRefused: "2026-05-01", refusals: 1 },
        busy: { firstSeen: "2026-01-01", lastRefused: "2026-11-20", refusals: 9 },
        young: { firstSeen: "2026-11-01", lastRefused: null, refusals: 0 },
      },
    };
    const ids = ["quiet", "lapsed", "busy", "young", "unseen"];
    const now = new Date("2026-12-01T00:00:00Z");
    expect(staleGuards(ledger, ids, { now }).map((row) => row.id)).toEqual(["quiet", "lapsed"]);
    expect(staleGuards(ledger, ids, { now, days: 20 }).map((row) => row.id)).toEqual([
      "quiet",
      "young",
      "lapsed",
    ]);
  });
});
