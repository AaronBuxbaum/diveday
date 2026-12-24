import { describe, expect, it } from "vitest";
import { everyPage, newestReport } from "./fetch-base-coverage.mjs";

const artifact = (id, head_sha, more = {}) => ({
  expired: false,
  workflow_run: { id, head_sha, head_branch: "main" },
  ...more,
});

describe("newestReport", () => {
  it("takes the report of the nearest commit, not the newest upload", () => {
    const artifacts = [artifact(9, "later-than-base"), artifact(7, "older"), artifact(8, "parent")];
    expect(newestReport(artifacts, ["base", "parent", "older"])).toBe(8);
  });

  it("leaves expired reports and other branches' reports alone", () => {
    const branch = { workflow_run: { id: 2, head_sha: "base", head_branch: "feature" } };
    expect(newestReport([artifact(1, "base", { expired: true }), branch], ["base"])).toBeNull();
  });
});

describe("everyPage", () => {
  it("finds a report past the first page and stops at the last", () => {
    const first = Array.from({ length: 100 }, (_, id) => artifact(id, `later-${id}`));
    const pages = [first, [artifact(500, "base")]];
    const asked = [];
    const all = everyPage((page) => {
      asked.push(page);
      return pages[page - 1];
    });
    expect(asked).toEqual([1, 2]);
    expect(newestReport(all, ["base"])).toBe(500);
  });
});
