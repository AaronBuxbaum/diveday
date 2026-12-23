import { describe, expect, it } from "vitest";
import type { ParsedComputerDive } from "@/lib/after-the-dive/computer-import";
import {
  type ImportReview,
  type ImportReviewEvent,
  importReviewReducer,
  readyToImport,
} from "./import-review";

const record: ParsedComputerDive = {
  sourceFormat: "csv",
  sourceId: null,
  device: null,
  localStart: "2031-10-14T23:40:00",
  startInstant: null,
  offsetMinutes: null,
  durationSeconds: null,
  maxDepthMeters: null,
  samples: [],
  gases: [],
  tanks: [],
  sourceUnits: { depth: null, temperature: null, pressure: null },
  warnings: [],
};
const opened: ImportReviewEvent = {
  type: "opened",
  requestKey: "k1",
  preview: {
    personName: "Priya",
    files: [],
    dives: [
      { key: "new", fingerprint: "1", record, duplicate: null },
      { key: "seen", fingerprint: "2", record, duplicate: "exact" },
    ],
  },
};

function following(...events: ImportReviewEvent[]): ImportReview {
  const review = [opened, ...events].reduce<ImportReview | null>(importReviewReducer, null);
  if (!review) throw new Error("the review closed");
  return review;
}
const settled: ImportReviewEvent[] = [
  { type: "reviewed", key: "new", on: true, requestKey: "k2" },
  { type: "targetConfirmed", on: true, requestKey: "k3" },
];

describe("importReviewReducer", () => {
  it("opens with every dive that is not already on file, and nothing settled", () => {
    const review = following();
    expect([...review.selected]).toEqual(["new"]);
    expect(readyToImport(review)).toBe(false);
  });

  it("is ready once each chosen dive is reviewed and the diver is confirmed", () => {
    expect(readyToImport(following(...settled))).toBe(true);
    const more = following(...settled, {
      type: "selected",
      key: "seen",
      on: true,
      requestKey: "k4",
    });
    expect(readyToImport(more)).toBe(false);
    const none = following(...settled, {
      type: "selected",
      key: "new",
      on: false,
      requestKey: "k4",
    });
    expect(readyToImport(none)).toBe(false);
  });

  it("asks for a dive's review again when its offset changes", () => {
    const review = following(...settled, {
      type: "offsetTyped",
      key: "new",
      offset: "-300",
      requestKey: "k4",
    });
    expect(review.offsets).toEqual({ new: "-300" });
    expect(readyToImport(review)).toBe(false);
  });

  it("keeps the request key for a retry and drops the result once an answer changes", () => {
    const result = { imported: 1, skipped: 0 };
    const committed = following(...settled, { type: "committed", result });
    expect(committed).toMatchObject({ requestKey: "k3", result });
    const changed = following(...settled, { type: "committed", result }, settled[0]);
    expect(changed).toMatchObject({ requestKey: "k2", result: null });
  });

  it("holds nothing once closed, whatever arrives late", () => {
    const closed = importReviewReducer(following(), { type: "closed" });
    expect(closed).toBeNull();
    expect(
      importReviewReducer(closed, { type: "committed", result: { imported: 1, skipped: 0 } }),
    ).toBeNull();
  });
});
