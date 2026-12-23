import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { keysOf } from "@/lib/platform/typed-record";
import { fileScopedShopContext } from "@/test/db";
import { hrefsIn } from "@/test/jsx-inspect";
import { MoneyGroup } from "./_components/groups/groups";
import SettingsLayout from "./layout";

const ctx = fileScopedShopContext();

const LAYOUTS = {
  boats: () => import("../boats/layout"),
  "trip-tags": () => import("../trip-tags/layout"),
  "safety-checklist": () => import("../safety-checklist/layout"),
};

describe("Settings destinations keep their navigation", () => {
  it.each(keysOf(LAYOUTS))("wraps %s in the shared settings layout", async (destination) => {
    const { default: layout } = await LAYOUTS[destination]();
    expect(layout).toBe(SettingsLayout);
  });

  it("keeps the protected dive-site destination outside the settings rail", async () => {
    expect(existsSync(new URL("../dive-sites/layout.tsx", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../dive-sites/page.tsx", import.meta.url))).toBe(true);
    const { default: page } = await import("../dive-sites/page");
    expect(page.name).toBe("StaffRoute");
  });

  it("offers bookkeeper settings from the hub", () => {
    const t = staffTranslator("en-US");
    for (const canPayments of [true, false]) {
      const money = MoneyGroup({
        view: {
          shop: ctx.shop,
          shopSlug: ctx.shop.slug,
          t,
          locale: "en-US",
          banner: undefined,
          activeSection: null,
          notSet: t("settings.main.summary.notSet"),
        },
        canPayments,
        canViewBilling: false,
        account: null,
        connectConfigured: false,
      });
      expect(hrefsIn(money).filter((href) => href.endsWith("/settings/bookkeeper"))).toEqual([
        `/shop/${ctx.shop.slug}/settings/bookkeeper`,
      ]);
    }
  });
});
