import { describe, expect, it } from "vitest";
import { findIssueProblems } from "./check-follow-ups.mjs";
import { driftedStacks, ISSUE_TITLE, issueBody, reconcileIssue } from "./infra-drift.mjs";

const alarm = { action: "Add", type: "AWS::CloudWatch::Alarm", id: "New", replacement: "False" };

function fakeTracker(issues = []) {
  const calls = [];
  return {
    calls,
    listIssues: () => issues,
    comment: (number, body) => calls.push(["comment", number, body]),
    closeIssue: (number) => calls.push(["close", number]),
    createIssue: (issue) => {
      calls.push(["create", issue.title]);
      return { number: 9 };
    },
  };
}

describe("driftedStacks", () => {
  it("names each stack with a change and leaves the unchanged ones out", () => {
    expect(
      driftedStacks([
        { stack: "DiveDay", changes: [alarm] },
        { stack: "DiveDayEmail", changes: [] },
      ]),
    ).toEqual(["DiveDay"]);
  });
});

describe("reconcileIssue", () => {
  const log = () => {};

  it("opens one issue whose body passes the follow-up guard", () => {
    const tracker = fakeTracker();
    expect(reconcileIssue({ stacks: ["DiveDay"], runUrl: "u", tracker, log })).toBe("opened");
    expect(tracker.calls).toEqual([["create", ISSUE_TITLE]]);
    const body = issueBody(["DiveDay"], "u");
    expect(findIssueProblems({ number: 0, title: ISSUE_TITLE, body }).problems).toEqual([]);
  });

  it("comments on the open issue instead of opening a second", () => {
    const tracker = fakeTracker([{ number: 4, title: ISSUE_TITLE }]);
    expect(reconcileIssue({ stacks: ["DiveDay"], tracker, log })).toBe("commented");
    expect(tracker.calls[0].slice(0, 2)).toEqual(["comment", 4]);
  });

  it("closes the issue once the diff is empty, and leaves alone a clean week with none open", () => {
    const tracker = fakeTracker([{ number: 4, title: ISSUE_TITLE }]);
    expect(reconcileIssue({ stacks: [], tracker, log })).toBe("closed");
    expect(tracker.calls.at(-1)).toEqual(["close", 4]);
    expect(reconcileIssue({ stacks: [], tracker: fakeTracker(), log })).toBe("nothing");
  });
});
