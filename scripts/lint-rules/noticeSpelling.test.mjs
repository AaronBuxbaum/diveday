import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/boats/page-body.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "noticeSpelling");

describe("noticeSpelling", () => {
  it.each([
    ["an underscore", 'const bad = notice === "boat_radio_invalid";'],
    ["a capital", 'const bad = notice === "Invalid";'],
    ["a negation", 'const bad = payNotice !== "code_used_up";'],
    ["a member", 'const bad = params.notice === "boat_radio_invalid";'],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it.each([
    ["a kebab code", 'const ok = notice === "boat-radio-invalid";'],
    ["another name", 'const ok = reason === "did_not_dive";'],
    ["a variable", "const ok = notice === wanted;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });
});
