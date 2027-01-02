import { LOCALE_COOKIE } from "../src/i18n/locale-cookie";
import { diverTranslator } from "../src/i18n/messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { diver, signOut } from "./helpers";

const spanish = diverTranslator("es-ES");

const PAGES = [
  "/",
  "/about",
  "/pricing",
  "/privacy",
  "/terms",
  "/product",
  "/product/waivers",
  "/switching",
  "/switching/alongside",
  "/switching/spreadsheet",
  "/switching/fareharbor",
];

for (const path of PAGES) {
  test(`${path} is whole in the HTML, in the language each reader asked for`, async ({
    request,
  }) => {
    for (const [asked, t] of [
      ["en-US", diver],
      ["es-ES", spanish],
    ] as const) {
      const response = await request.get(path, { headers: { "accept-language": asked } });
      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"], "the same page for everybody").toContain(
        "s-maxage=",
      );
      const html = await response.text();
      expect(html).toContain(`>${t("marketing.common.tryDemo")}<`);
      expect(html, "nothing left for the app to fill in").not.toContain("<!--$?-->");
    }
  });
}

test.describe("on a Spanish phone", () => {
  test.use({ locale: "es-ES" });

  test("the address of a Spanish page is never the folder it is built in", async ({ page }) => {
    await page.goto("/pricing");
    await expect(page).toHaveURL(/\/pricing$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "es-ES");
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      /\/pricing\?lang=es$/,
    );
    await expect(page.locator('a[href^="/es"]')).toHaveCount(0);
  });

  test("a reader who picked English gets English on a Spanish phone, and through the next page", async ({
    page,
    baseURL,
  }) => {
    await page
      .context()
      .addCookies([{ name: LOCALE_COOKIE, value: "en-US", url: String(baseURL) }]);
    await page.goto("/about");
    await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
    await page
      .getByRole("banner")
      .getByRole("link", { name: diver("nav.pricing"), exact: true })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      diver("marketing.pricing.heroTitle"),
    );
  });
});

test.describe("signed in", () => {
  signedInAsOwner();

  test("a page built for everybody offers a staffer their shop, until they sign out", async ({
    page,
  }) => {
    const door = page.getByRole("banner").getByRole("link", { name: diver("nav.goToShop") });
    await page.goto("/pricing");
    await expect(door).toHaveAttribute("href", "/shop/blue-mantis");
    await door.click();
    await signOut(page);
    await expect(
      page.getByRole("banner").getByRole("link", { name: diver("nav.signIn") }),
    ).toBeVisible();
    await expect(door).toHaveCount(0);
  });
});
