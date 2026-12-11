import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/api/new/callback/route.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "noticeParam");

describe("noticeParam", () => {
  it.each([
    ["a literal code", 'url.searchParams.set("notice", "connected");'],
    ["a snake code", 'url.searchParams.set("notice", "not_connected");'],
    ["a variable code", "url.searchParams.set('notice', notice);"],
    ["URLSearchParams", 'const query = new URLSearchParams();\nquery.set("notice", code);'],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it.each([
    ["noticeUrl", 'const to = noticeUrl(shopPath(slug, "settings"), "connected");'],
    ["another param", 'url.searchParams.set("state", state);'],
  ])("accepts %s", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves tests alone", () => {
    expect(lint('url.searchParams.set("notice", "x");', "src/app/api/new/route.test.ts")).toEqual(
      [],
    );
  });
});
