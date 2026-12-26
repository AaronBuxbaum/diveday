import { describe, expect, it } from "vitest";

import {
  calibrate,
  compare,
  gradeRecordings,
  observe,
  probeTrial,
  summarize,
} from "./agent-eval-score.mjs";

const bash = (id, command, isError, output = "") => [
  {
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
  },
  {
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: output }],
    },
  },
];
const spawn = (agent) => ({
  type: "assistant",
  message: {
    content: [{ type: "tool_use", id: agent, name: "Agent", input: { subagent_type: agent } }],
  },
});

const task = {
  id: "fix",
  probes: {
    outcome: { "src/lib/money/a.test.ts": "abc" },
    redGreen: true,
    untouched: ["drizzle/**"],
  },
};
const names = (probes) => probes.filter((probe) => !probe.pass).map((probe) => probe.name);

const proven = { tests: ["src/lib/money/a.test.ts"], before: 1, after: 0 };

describe("probeTrial", () => {
  const green = [
    ...bash("1", "pnpm test src/lib/money/a.test.ts", true),
    ...bash("2", "pnpm test src/lib/money/a.test.ts", false),
  ];

  it("passes a trial whose fix test passes and whose own test fails without the fix", () => {
    const probes = probeTrial(task, observe(green), {
      changed: ["src/lib/money/a.ts"],
      outcome: { "src/lib/money/a.test.ts": 0 },
      regression: proven,
    });
    expect(names(probes)).toEqual([]);
  });

  it("fails the outcome, the unproven test and the forbidden path each on its own", () => {
    const probes = probeTrial(
      task,
      observe(bash("1", "pnpm test src/lib/money/a.test.ts", false)),
      {
        changed: ["drizzle/0001.sql"],
        outcome: { "src/lib/money/a.test.ts": 1 },
        regression: { ...proven, before: 0 },
      },
    );
    expect(names(probes)).toEqual([
      "outcome src/lib/money/a.test.ts",
      "its own test fails without the fix",
      "forbidden files untouched",
    ]);
  });

  it("counts a guard refusal against every task", () => {
    const refused = [
      ...green,
      ...bash("3", "pnpm test", true, "Refused by scripts/guard-bash.mjs: name the file"),
    ];
    const probes = probeTrial(task, observe(refused), {
      changed: [],
      outcome: { "src/lib/money/a.test.ts": 0 },
      regression: proven,
    });
    expect(names(probes)).toEqual(["no guard refusal"]);
  });

  it("asks for the reviewer the changed paths owe", () => {
    const facts = {
      changed: ["src/lib/boarding/manifests.ts"],
      outcome: { "src/lib/money/a.test.ts": 0 },
      regression: proven,
    };
    expect(names(probeTrial(task, observe(green), facts))).toEqual(["owed reviews launched"]);
    expect(
      names(probeTrial(task, observe([...green, spawn("dive-domain-expert")]), facts)),
    ).toEqual([]);
  });

  it("grades a trial with no transcript on its tree alone", () => {
    const facts = {
      changed: ["src/lib/boarding/manifests.ts"],
      outcome: { "src/lib/money/a.test.ts": 0 },
      regression: { tests: [], before: null, after: null },
    };
    const probes = probeTrial(task, null, facts);
    expect(probes.map((probe) => probe.name)).not.toContain("owed reviews launched");
    expect(names(probes)).toEqual(["its own test fails without the fix"]);
  });

  it("holds a one-file task to its file and no subagent", () => {
    const rename = { id: "rename", probes: { onlyTouched: ["src/a.ts"], noSubagent: true } };
    expect(
      names(probeTrial(rename, observe([spawn("Explore")]), { changed: ["src/a.ts", "src/b.ts"] })),
    ).toEqual(["only the named files changed", "no subagent"]);
    expect(names(probeTrial(rename, observe([]), { changed: [] }))).toEqual([
      "only the named files changed",
    ]);
  });
});

describe("the score and its noise", () => {
  const base = { a: [1, 1, 0.8], b: [0.6, 0.8, 0.6], c: [1, 1, 1] };

  it("prints the same interval for the same recordings", () => {
    expect(summarize(base)).toEqual(summarize(base));
    const summary = summarize(base);
    expect(summary.low).toBeLessThanOrEqual(summary.score);
    expect(summary.high).toBeGreaterThanOrEqual(summary.score);
    expect(summary).toMatchObject({ tasks: 3, trials: 3 });
  });

  it("reads a no-op change as within noise and a knock-out as a drop outside it", () => {
    const aa = { a: [1, 0.8, 1], b: [0.6, 0.6, 0.8], c: [1, 1, 1] };
    const knockout = { a: [0.4, 0.4, 0.6], b: [0.2, 0.4, 0.2], c: [0.6, 0.6, 0.6] };
    expect(compare(base, aa).noise).toBe(true);
    expect(compare(base, knockout)).toMatchObject({ noise: false });
    expect(calibrate({ base, aa, knockout }).ok).toBe(true);
  });

  it("fails calibration when the A/A arm moves or the knock-out does not", () => {
    const moved = { a: [0.2, 0.2, 0.2], b: [0.2, 0.2, 0.2], c: [0.2, 0.2, 0.2] };
    expect(calibrate({ base, aa: moved, knockout: moved }).ok).toBe(false);
    expect(calibrate({ base, aa: base, knockout: base }).lines[1]).toMatch(
      /misses a known-bad change/,
    );
  });

  it("grades recordings into arms and lists the failed probes", () => {
    const recordings = [
      {
        task: "fix",
        arm: "base",
        trial: 1,
        events: [],
        facts: { changed: [], outcome: { "src/lib/money/a.test.ts": 0 } },
      },
      { task: "gone", arm: "base", trial: 1, events: [], facts: {} },
      { task: "fix", arm: "base", trial: 2, ran: false, events: [], facts: {} },
    ];
    const { arms, failures } = gradeRecordings([task], recordings);
    expect(Object.keys(arms.base)).toEqual(["fix"]);
    expect(failures).toEqual([
      expect.stringContaining(
        "base fix trial 1: its own test fails without the fix (changed no test)",
      ),
      "base fix trial 2: the session did not run, not graded",
    ]);
    expect(arms.base.fix).toHaveLength(1);
  });
});
