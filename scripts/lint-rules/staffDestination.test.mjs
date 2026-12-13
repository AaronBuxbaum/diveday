import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/search/CommandPalette.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "staffDestination");

describe("staffDestination", () => {
  it.each([
    ["a hand-built root", "const root = `/shop/${shopSlug}`;"],
    ["a quoted staff path", 'export const X = () => <a href="/shop/blue/settings">x</a>;'],
    ["a destination after the root", "const href = `${root}/settings`;"],
    ["a destination with a query", "const href = `${root}/trips?new=1`;"],
    ["a suffix read by hand", 'const href = `${root}${staffDestination("security").suffix}`;'],
    ["the notice path helper", 'const href = shopPath(slug, "settings");'],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBeGreaterThan(0);
  });

  it.each([
    "src/components/ShopNav.tsx",
    "src/components/ShopSectionNav.tsx",
    "src/components/ShopIdentityMenu.tsx",
    "src/app/shop/[shopSlug]/_components/StaffSectionTabs.tsx",
    "src/app/shop/[shopSlug]/(inbox-section)/layout.tsx",
    "src/app/shop/[shopSlug]/(inbox-section)/InboxTabs.tsx",
  ])(
    "refuses one in %s",
    (file) => {
      expect(lint("const href = `${root}/settings`;", file)).toEqual([`${file}:1`]);
    },
  );

  it("names the registry in its message", () => {
    const { diagnostics } = lintFixtures({ [FILE]: "const href = `${root}/settings`;\n" });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "staffDestination");
    expect(refusal?.message).toMatch(/STAFF_DESTINATIONS.*staffDestinationHref/s);
  });

  it.each([
    ["the registry's href", "const href = staffDestinationHref(staffShopRoot(slug), destination);"],
    ["one record's link", "const href = `${root}/divers/${diver.id}`;"],
    ["the per-device roll call", 'const href = "/offline-manifest";'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves a staff path outside the consumers alone", () => {
    expect(lint("const href = `${root}/settings`;", "src/components/Other.tsx")).toEqual([]);
  });
});
