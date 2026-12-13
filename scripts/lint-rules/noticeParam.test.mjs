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
    ["an appended param", 'query.append("notice", code);'],
    ["a params object", "const query = new URLSearchParams({ notice: code });"],
    ["a shorthand params object", "const query = new URLSearchParams({ form, notice });"],
    ["a template literal", "const to = `${path}?notice=saved`;"],
    ["a template after a query", "const to = `${path}?q=${q}&notice=${code}`;"],
    ["a template that starts the query", "const query = `notice=${code}`;"],
    ["a concatenation", 'const to = path + "?notice=" + code;'],
    ["a quoted path", 'redirect("/shop/blue/settings?notice=saved");'],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it.each([
    ["noticeUrl", 'const to = noticeUrl(shopPath(slug, "settings"), "connected");'],
    ["another param", 'url.searchParams.set("state", state);'],
    ["another params object", "const query = new URLSearchParams({ form: notice });"],
    ["a word that ends in notice", "const to = `${path}?pronotice=1`;"],
    ["the param read back", 'const code = url.searchParams.get("notice");'],
  ])("accepts %s", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the URL builder alone", () => {
    expect(lint("const query = `notice=${code}`;", "src/lib/platform/staff-notices.ts")).toEqual(
      [],
    );
  });

  it("leaves tests alone", () => {
    expect(lint('url.searchParams.set("notice", "x");', "src/app/api/new/route.test.ts")).toEqual(
      [],
    );
  });
});
