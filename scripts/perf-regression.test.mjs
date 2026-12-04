import { describe, expect, it } from "vitest";
import { KEEP, regressions, runFrom, withRun } from "./perf-regression.mjs";

const week = (ms) => ({ at: "2026-11-01", run: { today: { "cold-document": ms } } });

describe("perf-regression", () => {
  it("keeps the two watched timings of each route, nothing else", () => {
    expect(
      runFrom([
        {
          name: "today",
          samples: [
            { mode: "cold-document", elapsedMs: 2400.4 },
            { mode: "warm-document", elapsedMs: 900 },
            { mode: "uncached-navigation", elapsedMs: 1200.6 },
          ],
        },
      ]),
    ).toEqual({ today: { "cold-document": 2400, "uncached-navigation": 1201 } });
  });

  it("names a timing more than 30% over its weekly median", () => {
    const history = [week(2000), week(2100), week(1900), week(9000)];
    expect(regressions(history, { today: { "cold-document": 2800 } })).toEqual([
      { route: "today", mode: "cold-document", ms: 2800, baseline: 2050 },
    ]);
    expect(regressions(history, { today: { "cold-document": 2600 } })).toEqual([]);
  });

  it("stays quiet until a route has three earlier runs", () => {
    expect(regressions([week(1000), week(1000)], { today: { "cold-document": 9000 } })).toEqual([]);
  });

  it("keeps the last eight runs", () => {
    let history = [];
    for (let n = 0; n < KEEP + 3; n += 1) history = withRun(history, { today: {} }, `run-${n}`);
    expect(history).toHaveLength(KEEP);
    expect(history[0].at).toBe("run-3");
  });
});
