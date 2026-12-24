import { DEMO_SHOP_BRAND_COLOR } from "@/db/seed/identifiers";
import { deriveBrandTheme } from "@/lib/shop-setup/brand";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { cancelEmbeddedDeparture } from "./embed-departure-helpers";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

/**
 * The embed catalogue (ADR 20260901-diveday-reimagined, decision 2, slice 13d):
 * the widget views are embeds by path, the loader turns one line on a host
 * page into a framed widget carrying the host's colour, and the generator
 * composes the snippet the loader reads.
 */
test.describe("the widget views", () => {
  test("a cancelled embedded departure sends divers back to the schedule", async ({
    page,
    browser,
    staffStorageState,
  }) => {
    const staffContext = await browser.newContext({
      storageState: await staffStorageState("owner"),
    });
    try {
      const staffPage = makeActivitySafe(await staffContext.newPage());
      // The embed points at the configured public origin (a reserved test
      // domain in this harness); verify its full-schedule destination and
      // top-frame target without navigating out of the local test server.
      await cancelEmbeddedDeparture(staffPage, page);
    } finally {
      await staffContext.close();
    }
  });
  test("a widget renders chrome-free, allows framing, and carries the credit", async ({ page }) => {
    const response = await page.goto("/s/blue-mantis/embed/grid");
    expect(response?.status()).toBe(200);
    expect(response?.headers()["x-frame-options"]).toBeUndefined();
    await expect(page.getByRole("link", { name: diver("shopChrome.credit") })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Public shop" })).toHaveCount(0);
    // Every card's action leaves the frame for the real page.
    const first = page.getByRole("link", { name: "Book" }).first();
    await expect(first).toBeVisible();
    await expect(first).toHaveAttribute("target", "_top");
  });

  /**
   * **The reviews widget** (K3): the shop's published, moderated reviews on its
   * own website — the archive's rules, framed. Signed the way the archive signs
   * and leaving the frame for the archive itself.
   */
  test("the reviews widget quotes the shop's published reviews and opens the archive", async ({
    page,
  }) => {
    const response = await page.goto("/s/blue-mantis/embed/reviews");
    expect(response?.status()).toBe(200);
    expect(response?.headers()["x-frame-options"]).toBeUndefined();
    await expect(page.getByRole("region", { name: diver("reviews.sectionTitle") })).toBeVisible();
    await expect(page.getByText(/\d+ reviews?$/).first()).toBeVisible();
    const all = page.getByRole("link", { name: diver("reviews.allTitle") });
    await expect(all).toHaveAttribute("target", "_top");
    await expect(all).toHaveAttribute("href", /\/s\/blue-mantis\/reviews$/);
    await expect(page.getByRole("navigation", { name: "Public shop" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: diver("shopChrome.credit") })).toBeVisible();
  });

  test("an unknown widget is a plain 404", async ({ page }) => {
    const response = await page.goto("/s/blue-mantis/embed/nope");
    expect(response?.status()).toBe(404);
  });

  test("a widget wears the host page's color and face when the loader says so", async ({
    page,
  }) => {
    await page.goto("/s/blue-mantis/embed/courses?brand=%23b45309&font=Georgia%2C%20serif");
    const primary = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
    );
    // The host's colour is darkened one step so it reads as text on the
    // widget's ground (deriveBrandTheme), the same rule a shop's own colour
    // gets on the storefront; #b45309 alone reads at 4.6:1 on white but not
    // on the sand.
    expect(primary).toBe("#a64c08");
    const font = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim(),
    );
    expect(font).toBe("Georgia, serif");
  });

  /**
   * **One course, framed** (issue #1284) — the third of the ADR's four "what
   * it shows" answers, and the first that narrows a *list* rather than picking
   * a single object.
   *
   * The slug is read off the shop's own course catalogue rather than written
   * down here, because which courses the demo publishes is the seed's business
   * and moves when it does.
   */
  test("the courses widget frames one course when the snippet names it", async ({ page }) => {
    await page.goto("/s/blue-mantis/embed/courses");
    const rows = page.getByRole("listitem");
    // **Wait for the second row, do not count once.** `goto` resolves on
    // `load`, and under partial prerendering the static shell is what has
    // loaded by then — the courses stream in behind it. `count()` does not
    // retry, so reading it there returns whatever has arrived, which on a
    // loaded CI runner was 0 (shard 1/4, 2026-09-04). Asserting the second row
    // is visible says the same thing this needs — more than one course — and
    // waits for it, so everything read below is present by construction.
    await expect(rows.nth(1)).toBeVisible();
    const firstTitle = (await rows.first().locator("p").first().textContent())?.trim() ?? "";
    const slug = new URL(
      (await rows.first().getByRole("link").getAttribute("href")) ?? "",
      "https://diveday.example",
    ).pathname
      .split("/")
      .pop();

    await page.goto(`/s/blue-mantis/embed/courses?show=${slug}`);
    await expect(page.getByRole("listitem")).toHaveCount(1);
    await expect(page.getByRole("listitem").first()).toContainText(firstTitle);
  });

  test("a course the shop does not publish renders not-found, never an empty list", async ({
    page,
  }) => {
    // The same call the departure widget already makes: a shop that
    // unpublished the course its blog post frames should see the frame say so,
    // because an empty panel reads as a bug in DiveDay rather than a decision
    // the shop made.
    //
    // **The status is 200 and that is not the bug it looks like.** Under
    // partial prerendering the static shell has already gone out by the time
    // the page body runs `notFound()`, so a `notFound()` inside a page can only
    // change the body (`src/lib/public-site/embed-routes.ts` says the same of the widget
    // path, which is why *that* case is answered by the proxy instead). A path
    // is enumerable and a crawler will try one; a `?show=` value is not, so
    // this stays where the departure widget already stands rather than growing
    // a second proxy rule for a query parameter.
    const response = await page.goto("/s/blue-mantis/embed/courses?show=no-such-course");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("listitem")).toHaveCount(0);
  });

  test("the storefront itself cannot be recolored by URL", async ({ page }) => {
    await page.goto("/s/blue-mantis?brand=%23b45309");
    const primary = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
    );
    // The seeded shop's own blue, never the colour the URL asked for.
    expect(primary).not.toBe(deriveBrandTheme("#b45309").primary);
    expect(primary).toBe(deriveBrandTheme(DEMO_SHOP_BRAND_COLOR).primary);
  });
});

test.describe("the loader on a host page", () => {
  test("turns one line into a frame carrying the host's color, and grows it to fit", async ({
    page,
    baseURL,
  }) => {
    await page.goto("/");
    await page.setContent(`<!doctype html>
      <html><head><style>body{font-family: Georgia, serif} a{color:#b45309}</style></head>
      <body><p><a href="#">a host link</a></p>
      <script async src="${baseURL}/embed.js"></script>
      <div data-diveday="grid" data-shop="blue-mantis" data-look="site" data-lang="auto"></div>
      </body></html>`);
    const frame = page.locator('iframe[data-diveday-frame="grid"]');
    await expect(frame).toHaveAttribute(
      "src",
      /\/s\/blue-mantis\/embed\/grid\?brand=%23b45309&font=Georgia%2C\+serif/,
    );
    // The crawlable credit sits on the host page, after the frame, as the old
    // iframe snippet carried it.
    await expect(page.getByRole("link", { name: diver("shopChrome.credit") })).toHaveAttribute(
      "href",
      /utm_source=embed/,
    );
    // The frame reports its own height; the loader grows to fit.
    await expect
      .poll(async () => Number.parseInt((await frame.evaluate((el) => el.style.height)) || "0", 10))
      .not.toBe(480);
  });

  /**
   * **A widget with nothing to show folds away** (#2317). Reef Line Divers is
   * a listed shop with no reviews (`seed/listed-shops.ts`); its reviews widget
   * reports a height of 0, and the loader takes the frame and the credit off
   * the host page instead of leaving a blank 120px box under "Bookings by DiveDay".
   */
  test("folds a reviews widget with nothing to show, credit and all", async ({ page, baseURL }) => {
    await page.goto("/");
    await page.setContent(`<!doctype html><html><body>
      <script async src="${baseURL}/embed.js"></script>
      <div data-diveday="reviews" data-shop="reef-line-divers" data-look="light" data-lang="auto"></div>
      </body></html>`);
    const frame = page.locator('iframe[data-diveday-frame="reviews"]');
    // The wait for `embed.js` itself, sized to the fetch as the lightbox test
    // below explains (issue #1595); the frame mounts at 480px, then folds.
    await expect(frame).toHaveAttribute("src", /\/s\/reef-line-divers\/embed\/reviews/, {
      timeout: 15_000,
    });
    await expect.poll(() => frame.evaluate((el) => el.style.height)).toBe("0px");
    await expect(page.getByRole("link", { name: diver("shopChrome.credit") })).toBeHidden();
  });

  test("a lightbox link opens the booking page over the host page, and Escape closes it", async ({
    page,
    baseURL,
  }) => {
    await page.goto("/");
    await page.setContent(`<!doctype html><html><body>
      <script async src="${baseURL}/embed.js"></script>
      <a href="${baseURL}/s/blue-mantis" data-diveday="lightbox" data-shop="blue-mantis" data-look="light" data-lang="auto">Book a dive</a>
      </body></html>`);
    const link = page.getByRole("link", { name: staff("settings.embed.bookButton.buttonText") });
    // **This assertion is the wait for `embed.js`, not a check on a settled
    // page.** `setContent` above hands the browser an `async` script tag; the
    // style asserted here is the first thing the loader does once that script
    // has been fetched and run, so the clock covers a network fetch, not a
    // render. The 8s default (playwright.config.ts) is sized for "a warm
    // assertion settles well under a second", which this one is not, and it ran
    // out on shard 1/4 of #1592 while the same test passed locally in 2.6-2.8s
    // (issue #1595). Sized to the fetch, on the one assertion that waits for it.
    await expect(link).toHaveCSS("display", "inline-block", { timeout: 15_000 });
    await link.click();
    // A native modal <dialog>: the browser owns the top layer, the inert page
    // behind it, Escape and the Tab loop; this is the loader's side of it.
    const sheet = page.getByRole("dialog", { name: staff("settings.embed.bookButton.buttonText") });
    await expect(sheet.locator("iframe")).toHaveAttribute(
      "src",
      /\/s\/blue-mantis\/embed\/calendar(\?|$)/,
    );
    await expect(sheet.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(link).toBeFocused();
    await expect(page.locator("body")).toHaveCSS("overflow", "visible");
    // The close button and a click on the scrim end it too, and the host page
    // gets its scroll back each time.
    await link.click();
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toHaveCount(0);
    await link.click();
    await expect(sheet).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(sheet).toHaveCount(0);
    await expect(link).toBeFocused();
  });
});

test.describe("the generator", () => {
  signedInAsOwner();

  test("composes the snippet from what the shop chose", async ({ page }) => {
    await page.goto("/shop/blue-mantis/settings/embed");
    await page.locator('[data-hydrated="true"], main').first().waitFor();
    const snippet = page.getByLabel(staff("settings.embed.code"));
    await expect(snippet).toHaveValue(/data-diveday="calendar"/);
    // The radios are screen-reader-only inside their tile labels, so the tile
    // (the label) is what a pointer hits — clicking the input itself waits
    // forever on a 1px clipped box.
    const tile = (text: RegExp) => page.locator("label").filter({ hasText: text });
    await page.getByText(staff("settings.embed.moreFormats"), { exact: true }).click();
    await tile(/^Grid/).click();
    await expect(snippet).toHaveValue(/data-diveday="grid"/);
    await tile(/^DiveDay$/).click();
    await expect(snippet).toHaveValue(/data-look="light"/);
    await tile(/^QR code/).click();
    await expect(page.getByAltText(staff("settings.embed.qrAlt"))).toBeVisible();
    await tile(/^Partner link/).click();
    // By role: "Partner" also labels the tile's radio and the section, and
    // "Referral link" the section and its Copy button.
    await page
      .getByRole("textbox", { name: "Partner (optional)", exact: true })
      .fill("The Reef Hotel");
    await expect(page.getByRole("textbox", { name: /^Referral link/ })).toHaveValue(
      /utm_campaign=the-reef-hotel/,
    );
  });
});
