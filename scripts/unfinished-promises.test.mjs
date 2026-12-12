import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  claimsLocalGreen,
  isHandoff,
  LOCAL_GREEN_REASON,
  lastAssistantText,
  promisedSentence,
  promisesUnfinishedWork,
  reasonFor,
} from "./unfinished-promises.mjs";

/**
 * The guard exists because of a specific, boring failure: a session ended three
 * turns running on a sentence describing what it would do next, did none of it,
 * and the user watched silence until they asked whether it was still working.
 *
 * Its whole risk is the opposite failure — blocking a turn that was right to
 * end. So these cases are weighted toward the benign endings, and the real
 * offender is pinned verbatim.
 */
describe("promisesUnfinishedWork", () => {
  const DIRTY = true;

  it("catches the sentence that actually caused this", () => {
    expect(
      promisesUnfinishedWork(
        "The concurrency guard is green.\n\nNow the queued work: dropping `roll_call_crew_attestations`, and the wait-list mark.",
        DIRTY,
      ),
    ).toBe(true);
  });

  it.each([
    "Next I'll run the visual suite.",
    "Two streams left. Once they land, I'll drop the table.",
    "That's fixed. I'll now pick up the wait-list mark.",
    "Still to do: the seed scenario and its capture.",
  ])("catches %j", (text) => {
    expect(promisesUnfinishedWork(text, DIRTY)).toBe(true);
  });

  it.each([
    // A question hands the turn back on purpose. This is a good ending.
    ["Everything is green and pushed. Want me to open the PR?", "a question"],
    ["I've stopped here — say the word and I'll drop the table.", "an explicit handoff"],
    ["Done: the guard is fixed and four regression tests pin it.", "a plain completion"],
    // The promise describes the *user's* next step, not the session's.
    ["Merged. CI will post the visual report when it finishes.", "somebody else's next step"],
  ])("leaves %j alone (%s)", (text) => {
    expect(promisesUnfinishedWork(text, DIRTY)).toBe(false);
  });

  /**
   * AGENTS.md: a turn that ends on a question is a fine ending; one that ends on an
   * intention is not. The question phrases are exemptions (`HANDOFFS`), never part of
   * what blocks, and each one holds even beside a promise and without a trailing `?`.
   */
  it.each([
    "Next I'll drop the table. Let me know if you would rather keep it",
    "I'll then run the visual suite. Want me to open the PR first",
    "Then I'll add the capture. Shall I stack it on the open branch",
    "Next I'll file the follow-up. Would you like it labelled waiting-on-external",
  ])("treats a closing question as a handoff: %j", (text) => {
    expect(promisesUnfinishedWork(text, DIRTY)).toBe(false);
  });

  it("leaves a promise alone when the tree is clean", () => {
    // "Finished and pushed, here is what happens next" is the ordinary way a
    // completed piece of work ends, and it reads identically to the offender.
    // The dirty tree is what separates them.
    expect(promisesUnfinishedWork("Pushed. Next I'll watch CI.", false)).toBe(false);
  });

  it("reads only the closing paragraphs", () => {
    // A promise quoted from a subagent's report, or recounted mid-turn, is not
    // this turn ending on one — otherwise every long relay would trip it.
    const buried = `An agent reported: "Next I'll re-shoot the capture."\n\n${"Everything below is a finished summary. ".repeat(40)}`;
    expect(promisesUnfinishedWork(buried, DIRTY)).toBe(false);
  });
});

/**
 * A block costs one more full-context turn (2026-10-14 token review, ideas row 8). So the block
 * stays, but never on a turn that asked something, and its reason is short and names the one
 * thing to do, so the extra turn is a single tool call or a single sentence.
 */
describe("the cost of a block", () => {
  it("never blocks a closing paragraph whose last sentence is the question", () => {
    const text = "Next I'll drop the table.\n\nWhich base do you want, main or the stack?**";
    expect(isHandoff(text)).toBe(true);
    expect(promisesUnfinishedWork(text, true)).toBe(false);
  });

  it.each([
    // Security review of #2584, finding 2: a question inside a list is not a handoff.
    "- shipped A\n- open question: does B matter?\n- next I'll do C and push",
    "Which base do you want, main or the stack? Then I'll push.",
    "Still to do: the capture. Do you want it in this PR? Otherwise it goes next.",
  ])("still blocks when the question is not the last sentence: %j", (text) => {
    expect(isHandoff(text)).toBe(false);
    expect(promisesUnfinishedWork(text, true)).toBe(true);
  });

  it("still blocks when the question is in an earlier paragraph, not the closing one", () => {
    expect(
      promisesUnfinishedWork(
        "Should this be a column? It should.\n\nNext I'll add the migration.",
        true,
      ),
    ).toBe(true);
  });

  it("quotes the sentence that promised the work", () => {
    expect(
      promisedSentence("The guard is green. Once it lands, I'll drop the table. Done for now."),
    ).toBe("Once it lands, I'll drop the table.");
    expect(promisedSentence("Nothing promised here.")).toBe("");
  });

  it("names the promise and the exact next step, in a few short lines", () => {
    const reason = reasonFor({ promise: "Next I'll run the visual suite.", uncommitted: 3 });
    expect(reason).toContain('"Next I\'ll run the visual suite."');
    expect(reason).toContain("3 uncommitted paths");
    expect(reason).toContain("TaskCreate");
    expect(reason.split("\n").length).toBeLessThanOrEqual(4);
    expect(reason.length).toBeLessThan(600);
  });
});

describe("lastAssistantText", () => {
  const write = (lines) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "promises-")), "t.jsonl");
    writeFileSync(file, `${lines.join("\n")}\n`);
    return file;
  };
  const assistant = (text) =>
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });

  it("takes the last assistant message, not the last line", () => {
    const file = write([
      assistant("earlier"),
      JSON.stringify({ type: "user", message: { content: "a reply" } }),
      assistant("closing"),
      JSON.stringify({ type: "system", content: "a hook fired" }),
    ]);
    expect(lastAssistantText(file)).toBe("closing");
  });

  it("skips a tool-only assistant turn, which has no closing message", () => {
    const file = write([
      assistant("the real closing message"),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "Bash", input: {} }] },
      }),
    ]);
    expect(lastAssistantText(file)).toBe("the real closing message");
  });

  it("survives a malformed line rather than throwing", () => {
    // The hook fails open, and this is the most likely reason it would need to.
    const file = write(["{not json", assistant("closing")]);
    expect(lastAssistantText(file)).toBe("closing");
  });
});

describe("a closing message that claims the whole suite passed locally", () => {
  it("refuses the claim, and names the form to report instead", () => {
    expect(claimsLocalGreen("Done: pushed the fix, all tests pass locally.")).toBe(true);
    expect(claimsLocalGreen("All the tests passed locally, so this is ready.")).toBe(true);
    expect(LOCAL_GREEN_REASON).toContain("verify --push green");
  });

  it("leaves a report of what ran, and a claim quoted early in a long message, alone", () => {
    expect(claimsLocalGreen("verify --push green; Not run here: the visual captures.")).toBe(false);
    expect(claimsLocalGreen("pnpm test src/a.test.ts passes locally; CI runs the rest.")).toBe(
      false,
    );
    expect(
      claimsLocalGreen(`The old note said all tests pass locally. ${"x ".repeat(400)}Pushed.`),
    ).toBe(false);
  });
});
