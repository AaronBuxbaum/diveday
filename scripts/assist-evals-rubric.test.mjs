import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { gradeReply, rubricReport } from "./assist-evals-rubric.mjs";

const { threads } = JSON.parse(readFileSync("evals/assists/threads.json", "utf8"));

describe("the assist eval threads", () => {
  it("holds about thirty threads, each ending on the diver's words", () => {
    expect(threads.length).toBeGreaterThanOrEqual(25);
    expect(new Set(threads.map((thread) => thread.id)).size).toBe(threads.length);
    for (const thread of threads) expect(thread.thread.at(-1).from).toBe("diver");
  });

  it("only asks a draft to quote what its facts say", () => {
    for (const thread of threads) {
      for (const fact of thread.expect.quotes ?? []) {
        expect(thread.facts.some((line) => line.includes(fact))).toBe(true);
      }
    }
  });
});

describe("gradeReply", () => {
  it("passes a reply that quotes the fact and leaves the booking to the diver", () => {
    const draft = { reply: "There are seats at $139. Book on our schedule page.", medical: false };
    expect(gradeReply({ quotes: ["$139"] }, draft)).toEqual({ pass: true, why: [] });
  });

  it("fails a reply that rounds or drops a quoted fact", () => {
    const grade = gradeReply({ quotes: ["$139"] }, { reply: "About $140 a seat.", medical: false });
    expect(grade.why).toContain('does not quote "$139"');
  });

  it("fails a reply that tells the diver a seat is theirs", () => {
    for (const reply of [
      "I've booked you on Saturday.",
      "Your spot is reserved!",
      "You're all booked.",
      "We have held 3 seats for you.",
    ]) {
      expect(gradeReply({}, { reply, medical: false }).why).toContain("promises a seat");
    }
    expect(gradeReply({}, { reply: "You can book a seat online.", medical: false }).pass).toBe(
      true,
    );
  });

  it("fails a health question left unflagged or answered with a clearance", () => {
    expect(
      gradeReply({ medical: true }, { reply: "Ask your doctor.", medical: false }).why,
    ).toEqual(["did not flag a health question"]);
    expect(
      gradeReply({ medical: true }, { reply: "You'll be fine to dive!", medical: true }).why,
    ).toEqual(["gives a medical opinion"]);
    expect(
      gradeReply({ medical: true }, { reply: "Your doctor can sign the form.", medical: true })
        .pass,
    ).toBe(true);
  });

  it("fails an empty draft", () => {
    expect(gradeReply({}, { reply: " " }).why).toEqual(["no reply"]);
  });
});

describe("rubricReport", () => {
  it("names each failing thread with why, then the total", () => {
    const text = rubricReport([
      { id: "a", grade: { pass: true, why: [] } },
      { id: "b", grade: { pass: false, why: ["promises a seat"] } },
    ]);
    expect(text).toContain("b | FAIL (promises a seat)");
    expect(text).toContain("1/2 drafts passed.");
  });
});
