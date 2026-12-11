import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/proxy.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "cookieScope");

describe("cookieScope", () => {
  it.each([
    ["a response cookie", 'res.cookies.set("k", v, { path: "/", domain: ".dive.day" });'],
    ["the cookie store", 'cookieStore.set("k", v, { httpOnly: true, Domain: ".dive.day" });'],
    ["an awaited jar", 'const f = async () => (await cookies()).set("k", v, { domain: d });'],
    ["a quoted key", 'jar.set({ name: "k", value: v, "domain": ".dive.day" });'],
    ["a shorthand", "res.cookies.set(name, v, { path, domain });"],
    ["a spread's sibling", "res.cookies.set({ ...base, domain: host });"],
  ])("refuses a Domain on %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it.each([
    ["crossSubDomainCookies", "advanced: { crossSubDomainCookies: { enabled: true } }"],
    ["cookieDomain", 'advanced: { cookieDomain: ".dive.day" }'],
    ["defaultCookieAttributes", 'advanced: { defaultCookieAttributes: { domain: ".dive.day" } }'],
  ])("refuses better-auth's %s knob", (_name, body) => {
    const file = "src/db/accounts/auth.ts";
    expect(lint(`export const auth = betterAuth({ ${body} });`, file)).toEqual([`${file}:1`]);
  });

  it("names the media host in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'res.cookies.set("k", v, { domain: ".dive.day" });\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "cookieScope");
    expect(refusal?.message).toMatch(/media\.dive\.day/);
  });

  it.each([
    ["a host-only cookie", 'res.cookies.set("k", v, { path: "/", httpOnly: true, secure: true });'],
    ["a domain that is not a cookie's", "const map = new Map(); map.set(key, { domain: d });"],
    ["an email domain", "export const split = (email) => ({ domain: email.split('@')[1] });"],
    [
      "the secure-cookie switch",
      "export const auth = betterAuth({ advanced: { useSecureCookies: true } });",
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves a test alone", () => {
    const file = "src/proxy.test.ts";
    expect(lint('res.cookies.set("k", v, { domain: ".x" });', file)).toEqual([]);
  });
});
