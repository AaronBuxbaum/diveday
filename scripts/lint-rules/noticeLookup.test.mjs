import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/gear/page-body.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "noticeLookup");

describe("noticeLookup", () => {
  it.each([
    ["a constant map", "const banner = NOTICES[notice];"],
    ["a map built by a call", "const banner = noticeMessages(t)[notice];"],
    ["a search param", "const banner = AUTH_NOTICES[params.notice];"],
    ["a named notice", "const banner = notices[pageNotice];"],
    ["an in guard", "const known = value in NOTICE_TONE;"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("names noticeFromParam in its message", () => {
    const { diagnostics } = lintFixtures({ [FILE]: "const banner = NOTICES[notice];\n" });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "noticeLookup");
    expect(refusal?.message).toMatch(/noticeFromParam\(code, map\)/);
  });

  it.each([
    ["noticeFromParam", "const banner = noticeFromParam(notice, NOTICES);"],
    ["another map", "const key = LINE_ADD_REFUSAL_KEYS[notice];"],
    ["another key", "const banner = NOTICES[code];"],
    ["an own-property guard", "const known = Object.hasOwn(NOTICE_TONE, value);"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the lookup itself alone", () => {
    expect(lint("const banner = notices[notice];", "src/lib/platform/staff-notices.ts")).toEqual(
      [],
    );
  });
});
