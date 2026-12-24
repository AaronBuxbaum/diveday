import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/PaymentsConnectCta.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "settingsFragment");

describe("settingsFragment", () => {
  it.each([
    ["a template", "export const h = (s: string) => `/shop/${s}/settings#stripe`;"],
    ["a plain string", 'export const h = "/settings#units";'],
    ["an href", 'export const L = () => <a href="/shop/x/settings#data">x</a>;'],
  ])("refuses a row spelled in %s", (_name, body) => {
    expect(lint(body).length).toBeGreaterThan(0);
  });

  it.each([
    ["the helper", 'export const h = (s: string) => settingsFragmentHref(s, "stripe");'],
    ["the page itself", 'export const h = "/shop/x/settings";'],
    ["a fragment elsewhere", 'export const h = "/shop/x/reports#stripe";'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the helper's own file alone", () => {
    const body = "export const p = (f: string) => `/settings#${f}`;";
    expect(lint(body, "src/lib/platform/settings-fragments.ts")).toEqual([]);
  });
});
