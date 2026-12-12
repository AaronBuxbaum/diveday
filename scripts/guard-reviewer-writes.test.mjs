import { describe, expect, it } from "vitest";

import { reviewerWriteRefusal } from "./guard-reviewer-writes.mjs";

const write = (agent_type, file_path) => ({ agent_type, tool_input: { file_path } });

describe("what a reviewer agent may write", () => {
  it("lets security-reviewer and dive-domain-expert write a review test", () => {
    expect(reviewerWriteRefusal(write("security-reviewer", "src/db/a.review.test.ts"))).toBeNull();
    expect(
      reviewerWriteRefusal(write("dive-domain-expert", "src/app/x/b.review.test.tsx")),
    ).toBeNull();
  });

  it("refuses either of them any other path, and names the review-test form", () => {
    for (const file of ["src/db/a.ts", "src/db/a.test.ts", "docs/agents/review-rubric.md"]) {
      const refusal = reviewerWriteRefusal(write("dive-domain-expert", file));
      expect(refusal, file).toContain(".review.test.ts");
      expect(refusal).toContain(file);
    }
    expect(
      reviewerWriteRefusal({
        agent_type: "security-reviewer",
        tool_input: { notebook_path: "n.ipynb" },
      }),
    ).toContain("n.ipynb");
  });

  it("reads a plugin-scoped agent name by its last segment", () => {
    expect(reviewerWriteRefusal(write("diveday:security-reviewer", "src/a.ts"))).not.toBeNull();
  });

  it("leaves the main session, other agents and a payload with no agent alone", () => {
    expect(reviewerWriteRefusal(write(undefined, "src/db/a.ts"))).toBeNull();
    expect(reviewerWriteRefusal(write("Explore", "src/db/a.ts"))).toBeNull();
    expect(reviewerWriteRefusal(null)).toBeNull();
  });
});
