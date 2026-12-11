import { describe, expect, it } from "vitest";
import {
  asksTheGate,
  reexportTarget,
  staffPageGates,
  tenantGateProblems,
} from "./check-tenant-gates.mjs";

describe("asksTheGate", () => {
  it("reads the helper, and nothing else", () => {
    expect(asksTheGate("const { shop } = await requireShopSurface(shopSlug);")).toBe(true);
    expect(asksTheGate("if (shop.id !== session.user.shopId) notFound();")).toBe(false);
    expect(asksTheGate("const shop = await getShopById(db, session.user.shopId);")).toBe(false);
  });

  it("does not take a comment naming the gate for the gate", () => {
    expect(asksTheGate("// requireShopSurface(shopSlug) is asked by the shell\nconst x = 1;")).toBe(
      false,
    );
    expect(asksTheGate("/* requireShopSurface(shopSlug) */ const x = 1;")).toBe(false);
  });
});

describe("reexportTarget", () => {
  it("follows a bare re-export of default to its sibling", () => {
    expect(reexportTarget('export { default } from "./SettingsPage";')).toBe("SettingsPage");
    expect(reexportTarget("export default function Page() {}")).toBeNull();
  });
});

describe("tenantGateProblems", () => {
  const pages = (extra) =>
    Array.from({ length: 40 }, (_, index) => ({
      page: `p${index}/page.tsx`,
      where: `p${index}/page.tsx`,
      gated: true,
    })).concat(extra);

  it("refuses a page with no gate, naming the module it renders", () => {
    const problems = tenantGateProblems(
      pages([{ page: "x/page.tsx", where: "x/XPage.tsx", gated: false }]),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("x/XPage.tsx");
  });

  it("refuses a walk that found almost nothing, so an empty tree is never green", () => {
    expect(tenantGateProblems([])).toHaveLength(1);
  });
});

describe("the staff tree as it stands", () => {
  it("gates every page through requireShopSurface", async () => {
    expect(tenantGateProblems(await staffPageGates())).toEqual([]);
  });
});
