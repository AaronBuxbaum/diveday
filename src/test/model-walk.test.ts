import { describe, expect, it } from "vitest";

import type { AppDb } from "@/db/client";
import { mermaidChart, walkAndChart } from "./model-walk";

type Fake = { transaction: (run: (tx: Fake) => Promise<void>) => Promise<void> };
const fake: Fake = { transaction: (run) => run(fake) };
const fakeDb = fake as unknown as AppDb;

describe("the model walk's state chart", () => {
  it("draws the named states once, from the start, without refusals or self-loops", () => {
    const chart = mermaidChart("empty", [
      { from: "empty", step: "book", to: "held", refused: false },
      { from: "empty", step: "book", to: "held", refused: false },
      { from: "held", step: "book", to: "held", refused: false },
      { from: "held", step: "cancel twice", to: "held", refused: true },
    ]);
    expect(chart.split("\n").filter((line) => line.includes("-->"))).toHaveLength(2);
    expect(chart).toContain(": empty\n");
    expect(chart).not.toContain("cancel twice");
  });

  it("charts a walk into its committed chart, collapsing raw states to named ones", async () => {
    const walk = await walkAndChart(
      {
        db: fakeDb,
        start: 0,
        startReal: null,
        steps: (state: number) => (state < 3 ? ["up"] : []),
        take: async (_db: AppDb, from: { state: number; real: null }) => ({
          accepted: true,
          state: from.state + 1,
          real: null,
        }),
      },
      { name: "model-walk-example", state: (n) => (n === 0 ? "none" : "some"), step: (s) => s },
    );
    expect(walk.states).toBe(4);
    expect(walk.chart.split("\n").filter((line) => line.includes(": up"))).toHaveLength(1);
  });
});
