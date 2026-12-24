import { describe, expect, it } from "vitest";
import { newestReport } from "./fetch-base-coverage.mjs";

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
