// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import "@/test/harness";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diveSites } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { diverTranslator } from "@/i18n/messages";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("@/features/platform/shops-cached", () => ({
  shopBySlugCached: vi.fn((slug: string) => getShopBySlug(ctx.db, slug)),
}));

import { default as DiveSitePage } from "./page";

afterEach(cleanup);

const t = diverTranslator("en-US");

describe("the day's beats", () => {
  it("stands the dive-site page's departures where its other beats stand", async () => {
    const [site] = await ctx.db
      .select({ slug: diveSites.slug })
      .from(diveSites)
      .where(eq(diveSites.shopId, ctx.shop.id))
      .limit(1);
    if (!site) throw new Error("the seed has no dive site");
    render(
      await DiveSitePage({
        params: Promise.resolve({ shopSlug: ctx.shop.slug, siteSlug: site.slug }),
      }),
    );
    const departures = screen
      .getByRole("heading", { level: 2, name: t("site.page.departuresHeading") })
      .closest("section");
    expect(departures).toHaveAttribute("id", "departures");
    expect(departures?.className).toBe("mt-6 scroll-mt-8");
  });
});
