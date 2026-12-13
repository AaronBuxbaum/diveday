// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diveSites } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { diverTranslator } from "@/i18n/messages";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";

const ctx = fileScopedShopContext();

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/headers", () => nextHeadersStub());
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn(async () => ctx.db) };
});
vi.mock("@/features/platform/shops-cached", () => ({
  shopBySlugCached: vi.fn((slug: string) => getShopBySlug(ctx.db, slug)),
}));

const { default: DiveSitePage } = await import("./page");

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
