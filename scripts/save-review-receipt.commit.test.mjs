import { describe, expect, it } from "vitest";

import { decide, reviewedCommit } from "./save-review-receipt.mjs";

const HEAD = "b".repeat(40);
const TOLD = "c".repeat(40);
const NAMED = "d".repeat(40);
const REPORT = `Verdict: PASS\n## Findings\n## Dropped\n- none; reviewed ${NAMED}`;
const prompt = (content) => JSON.stringify({ type: "user", message: { role: "user", content } });

describe("the commit a receipt stamps", () => {
  it("is the commit the reviewer was told to review, from its prompt", () => {
    const transcript = `${prompt(`Review the diff at ${TOLD} against origin/main.`)}\n`;
    expect(reviewedCommit(transcript, REPORT, HEAD)).toBe(TOLD);
    const parts = prompt([{ type: "text", text: `Review ${TOLD}.` }]);
    expect(reviewedCommit(parts, REPORT, HEAD)).toBe(TOLD);
  });

  it("is the commit the report names when the prompt names none, else HEAD", () => {
    expect(reviewedCommit(prompt("Review the branch."), REPORT, HEAD)).toBe(NAMED);
    expect(reviewedCommit("", "Verdict: PASS", HEAD)).toBe(HEAD);
  });

  it("files the receipt under that commit", () => {
    const outcome = decide(
      { agent_type: "dive-domain-expert", cwd: "/repo", last_assistant_message: REPORT },
      { head: HEAD, transcript: prompt(`Review ${TOLD}.`) },
    );
    expect(outcome.write.file).toBe(`/repo/.agent-out/reviews/${TOLD}/dive-domain-expert.md`);
    expect(outcome.write.text).toContain(`head: ${TOLD}\n`);
  });
});
