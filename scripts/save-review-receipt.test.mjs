import { describe, expect, it } from "vitest";

import { decide, handedBackReport } from "./save-review-receipt.mjs";

const HEAD = "b".repeat(40);
const REPORT = "Verdict: PASS\n## Findings\n## Dropped\n- none";

describe("save-review-receipt", () => {
  it("saves a receipt agent's report under its reviewed head", () => {
    const outcome = decide(
      { agent_type: "dive-domain-expert", cwd: "/repo", last_assistant_message: REPORT },
      { head: HEAD, transcript: "" },
    );
    expect(outcome.write.file).toBe(`/repo/.agent-out/reviews/${HEAD}/dive-domain-expert.md`);
    expect(outcome.write.text).toMatch(/^<!-- review-receipt -->\nagent: dive-domain-expert\n/);
  });

  it("sends a report that misses the rubric back once, then lets it stop", () => {
    const payload = { agent_type: "security-reviewer", last_assistant_message: "All good." };
    expect(decide(payload, { head: HEAD }).refuse).toMatch(/review-rubric\.md/);
    expect(decide({ ...payload, stop_hook_active: true }, { head: HEAD })).toEqual({});
  });

  it("leaves other agents and an unreadable head alone", () => {
    expect(
      decide({ agent_type: "Explore", last_assistant_message: REPORT }, { head: HEAD }),
    ).toEqual({});
    expect(
      decide({ agent_type: "referee-reviewer", last_assistant_message: REPORT }, { head: "" }),
    ).toEqual({});
  });

  it("prefers the report handed back through SubagentHandback over the closing text", () => {
    const line = JSON.stringify({
      message: {
        content: [{ type: "tool_use", name: "SubagentHandback", input: { message: REPORT } }],
      },
    });
    expect(handedBackReport(`not json SubagentHandback\n${line}`, "bye")).toBe(REPORT);
    expect(handedBackReport("", "closing")).toBe("closing");
  });
});
