import { describe, expect, it } from "vitest";
import { asksIfHuman, CANARY_AGENCIES, judgeCanary } from "./agency-canary.ts";
import forms from "./agency-canary-forms.json" with { type: "json" };

const today = "2026-12-22";
const page = (pageText) => ({ ok: true, pageText });
const judged = (over = {}) =>
  judgeCanary({
    agency: "naui",
    reply: page("No record was found."),
    form: forms.naui,
    expected: forms.naui,
    today,
    ...over,
  });

describe("the weekly agency canary", () => {
  it("has a recorded form for every agency it checks", () => {
    expect(Object.keys(forms).sort()).toEqual([...CANARY_AGENCIES].sort());
  });

  it("passes an agency that finds nobody on the recorded form", () => {
    expect(judged()).toEqual([]);
  });

  it("fails an answer the judge cannot read as nobody found", () => {
    expect(judged({ reply: page("Welcome to our new site") })).toEqual([
      "it answered unreadable, not no_record",
    ]);
  });

  it("fails a page the extension could not fill, naming why", () => {
    expect(judged({ reply: { ok: false, reason: "page_changed" } })).toEqual([
      "the extension could not check it: page_changed",
    ]);
  });

  it.each([
    ["a box is gone", { ...forms.naui, boxes: forms.naui.boxes.slice(1) }],
    ["the page moved", { ...forms.naui, path: "/verify/" }],
    ["no form was read", null],
  ])("fails when %s, even beside a good answer", (_, form) => {
    expect(judged({ form })).toEqual(["its form is not the recorded one"]);
  });

  it("fails an agency with no recorded form", () => {
    expect(judged({ expected: null })).toEqual(["no form is recorded for it"]);
  });

  it("leaves a bot check alone, and still compares the form beside it", () => {
    const reply = page("www.tdisdi.com\nPerforming security verification");
    expect(asksIfHuman(reply)).toBe(true);
    expect(asksIfHuman({ ok: false, reason: "captcha" })).toBe(true);
    expect(judged({ reply })).toEqual([]);
    expect(judged({ reply, form: null })).toEqual(["its form is not the recorded one"]);
  });
});
