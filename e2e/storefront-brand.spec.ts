import { MINTED_DEMO_BRAND_COLOR } from "../src/db/seed/identifiers";
import { DEMO_SHOP_BRAND } from "../src/db/seed/shop-brand";
import { diverTranslator } from "../src/i18n/messages";
import { deriveBrandTheme, deriveDarkBrandTheme } from "../src/lib/shop-setup/brand";
import { expect, test } from "./fixtures";

const diver = diverTranslator("en-US");

/**
 * Harbor (ADR 20260901-diveday-reimagined, decision 2): the storefront and the
 * embed wear the shop's brand. The canonical demo, Blue Mantis, wears a full
 * profile in its own blue (`src/db/seed/shop-brand.ts`), so the colour is
 * proved on a minted shop dressed in a different one (`privateShopBrand`,
 * `MINTED_DEMO_BRAND` in `src/db/seed/index.ts`): mantis green and Bricolage, which
 * only the shop's own choice can explain.
 *
 * The colour on screen is the derivation's, not the row's: `deriveBrandTheme`
 * moves a fill that would fail AA on the ground or on its own tint, so every
 * expectation here is the derivation's output rather than a literal.
 */
test.describe("the storefront wears the shop's brand", () => {
  test("the badge wall and the cover photo lead", async ({ page }) => {
    await page.goto("/s/blue-mantis");
    await expect(
      page.getByRole("heading", { level: 2, name: diverTranslator("en-US")("schedule.aboutShop") }),
    ).toBeVisible();
    await expect(
      page.getByAltText(DEMO_SHOP_BRAND.brandHeroImageAlt, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(diverTranslator("en-US")("demo.illustrationDisclosure"), { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Since 1998", { exact: true })).toBeVisible();
    await expect(
      page.getByText(diverTranslator("en-US")("brand.badges.padi_5_star")),
    ).toBeVisible();
    // An affiliation with an official logo file wears it beside the words
    // (H-20261123-badge-logos-shipped); PADI wears its placeholder mark (public/badges/SOURCES.md).
    const t = diverTranslator("en-US");
    const withLogo = page.getByRole("listitem").filter({ hasText: t("brand.badges.tripadvisor") });
    await expect(withLogo.locator('img[src*="tripadvisor"]')).toHaveCount(1);
    await expect(
      page
        .getByRole("listitem")
        .filter({ hasText: t("brand.badges.padi_5_star") })
        .locator('img[src*="padi"]'),
    ).toHaveCount(1);
    await expect(page.getByRole("link", { name: diver("shopChrome.credit") })).toBeVisible();
  });

  /** #4928: the demo shows a person and a sentence in the owner's voice, not only a brand. */
  test("the demo's welcome is signed, its notice posted, its pick and crew shown", async ({
    page,
  }) => {
    const t = diverTranslator("en-US");
    await page.goto("/s/blue-mantis");
    await expect(page.getByText(DEMO_SHOP_BRAND.welcomeText, { exact: true })).toBeVisible();
    await expect(page.getByText(DEMO_SHOP_BRAND.welcomeSigner, { exact: true })).toBeVisible();
    await expect(page.getByText(DEMO_SHOP_BRAND.noticeText, { exact: true })).toBeVisible();
    await expect(page.getByText(t("schedule.pick.eyebrow"), { exact: true })).toBeVisible();
    const crew = page.getByText(t("staffProfiles.heading"), { exact: true });
    await expect(crew).toBeVisible();
    // Yusra has no profile, so she is not on the page.
    await expect(page.getByText("Yusra")).toHaveCount(0);
  });

  /**
   * **The real photos load** (H-20261023-shop-photo-tile-in). Every visual capture answers the strip's
   * photos with one flat tile (`tileShopPhotos`, e2e/visual-harness.ts), so
   * this is the one test that sees the files themselves: each decodes to a
   * real size and carries its alt attribute, empty because the strip is
   * decorative (`ShopPhotoStrip`).
   */
  test("the photo strip's real photos load, each at a size and with its alt", async ({ page }) => {
    test.setTimeout(45_000);
    await page.goto("/s/blue-mantis");
    const strip = page.getByRole("list", { name: diverTranslator("en-US")("schedule.shopPhotos") });
    const photos = strip.locator("img");
    await expect(photos).toHaveCount(DEMO_SHOP_BRAND.shopfrontPhotoUrls.length);
    for (const photo of await photos.all()) {
      await photo.scrollIntoViewIfNeeded();
      await expect(photo).toHaveAttribute("alt", "");
      await expect(photo).toHaveJSProperty("complete", true);
      const size = await photo.evaluate((image: HTMLImageElement) => ({
        src: image.currentSrc,
        width: image.naturalWidth,
        height: image.naturalHeight,
      }));
      expect(size.width, size.src).toBeGreaterThan(64);
      expect(size.height, size.src).toBeGreaterThan(64);
    }
  });

  test.describe("a shop with a color of its own", () => {
    test.use({ privateShopBrand: true });

    test("paints its storefront and its embed in that color", async ({ page, privateShop }) => {
      test.setTimeout(45_000);
      const expected = deriveBrandTheme(MINTED_DEMO_BRAND_COLOR).primary;

      await page.goto(`/s/${privateShop.slug}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("style[data-brand-style]")).toHaveCount(1);
      const primary = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
      );
      expect(primary).toBe(expected);

      await page.goto(`/s/${privateShop.slug}/embed/calendar`);
      await expect(page.getByText(diver("shopChrome.credit"))).toBeVisible();
      await expect(page.getByText("Since 1998")).toHaveCount(0);
      const embedPrimary = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
      );
      expect(embedPrimary).toBe(expected);
    });
  });

  /**
   * **The storefront at depth, wearing the shop's own colour.** A branded
   * storefront rendered sub-AA in dark mode for as long as it did because
   * `BrandStyle` emitted one `:root` block that won in *both* schemes: mantis
   * green arrived at depth as its light-mode derivation, 3.39:1 on the dark
   * ground (issue #1265). `deriveDarkBrandTheme` is the fix; this proves its
   * block is the one that wins. The scheme rides the context (`test.use`), not
   * an `emulateMedia` on a live page, which raced the first paint (#1940).
   */
  test.describe("in the dark", () => {
    test.use({ privateShopBrand: true, colorScheme: "dark" });

    test("reads at depth in the shop's own color", async ({ page, privateShop }) => {
      await page.goto(`/s/${privateShop.slug}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("style[data-brand-style]")).toHaveCount(1);
      const primary = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
      );
      expect(primary, "the dark block did not win over globals.css's dark palette").toBe(
        deriveDarkBrandTheme(MINTED_DEMO_BRAND_COLOR).primary,
      );
    });
  });
});
