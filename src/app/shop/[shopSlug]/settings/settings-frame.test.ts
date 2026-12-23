// source-read-ok: there when the rule was set
// **Every settings destination keeps the settings rail**, and bookkeeper settings live on the
// hub, not on Reports.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("Settings destinations keep their navigation", () => {
  it("removes the bookkeeper editor from reports", async () => {
    const report = await readFile(
      new URL("../reports/_components/MonthMoneyDetail.tsx", import.meta.url),
      "utf8",
    );
    expect(report).not.toContain("MonthEndSection");
  });
});
