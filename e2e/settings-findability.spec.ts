import { DEMO_SHOP_SLUG } from "../src/db/demo/demo-shop";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAs, test } from "./fixtures";
import { openSettingsRail, openSettingsRow } from "./helpers";

const staff = staffTranslator("en-US");

/**
 * Settings used to be the longest page in the staff app — three groups of
 * cards past eight phone screens; it is a compact answers-first directory
 * now, but the door problems this spec guards predate that. Two things kept
 * a shop from getting down it: the group headings carried `id`/`scroll-mt`
 * anchors that nothing linked, and two surfaces a shop configures from here —
 * Team and Promo codes — had no card at all, reachable only from the nav's
 * "Set up" menu or ⌘K.
 *
 * This spec is the door test for both. The gating itself is H-20260724-staff-role-reach's
 * (e2e/role-permissions.spec.ts); what is asserted here is that the doors
 * exist for whoever may walk through them, and are absent — not disabled, not
 * explained — for whoever may not (ADR 20260724-role-gated-surfaces-hide-not-explain).
 *
 * The same responsive rail carries the settings destinations: a grouped
 * vertical map on desktop and a horizontal section bar on phones.
 */
const SHOP = DEMO_SHOP_SLUG;

test.describe("as owner", () => {
  signedInAs("owner");

  test("the sub-nav reaches each group, Settings opens Team, and Discounts opens packages", async ({
    page,
  }) => {
    await page.goto(`/shop/${SHOP}/settings`);

    // Existing group deep links remain usable.
    await page.goto(`/shop/${SHOP}/settings#money`);
    await expect(page.locator("h2#money")).toBeVisible();
    await page.goto(`/shop/${SHOP}/settings#data`);
    await expect(page.locator("h2#data")).toBeVisible();

    // Team: the row an owner opening Settings to add a colleague looks for.
    // The heading is the link now — a door row carries no separate CTA label.
    await page.goto(`/shop/${SHOP}/settings`);
    const rail = await openSettingsRail(page);
    await rail.getByRole("link", { name: "Team", exact: true }).click();
    await expect(page).toHaveURL(`/shop/${SHOP}/settings/team`);
    await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();

    // Discounts is Money's tab now, so Settings carries no door to it; dive
    // packages are a section of it (ADR 20261001-logbook; visual review
    // 2026-10-24, A26).
    await expect(page.getByRole("main").locator(`a[href="/shop/${SHOP}/promos"]`)).toHaveCount(0);
    await page.goto(`/shop/${SHOP}/promos#dive-packages`);
    await expect(page.getByRole("heading", { level: 2, name: "Dive packages" })).toBeVisible();
  });

  test("Settings opens on Basics, and a door reaches each other group", async ({ page }) => {
    await page.goto(`/shop/${SHOP}/settings`);
    const main = page.getByRole("main");
    const rail = await openSettingsRail(page);
    await expect(main.getByRole("heading", { level: 2 })).toHaveText([
      staff("settings.main.groups.basics"),
      staff("settings.main.everythingElse"),
    ]);
    await expect(main.getByRole("heading", { level: 3, name: "Contact" })).toBeVisible();
    await expect(
      main.getByText(staff("settings.main.searchListing.heading"), { exact: true }),
    ).toBeHidden();
    await expect(rail.getByRole("link", { name: "Diver messages" })).toHaveCount(0);

    await main
      .getByRole("link", { name: staff("settings.main.groups.website"), exact: true })
      .click();
    await expect(page).toHaveURL(`/shop/${SHOP}/settings#website`);
    await expect(main.getByRole("heading", { level: 2 })).toHaveText([
      staff("settings.main.groups.website"),
    ]);
    await expect(
      rail.getByRole("link", { name: staff("settings.main.shopPhotos.heading") }),
    ).toBeVisible();

    await rail
      .getByRole("link", { name: staff("settings.main.rail.overview"), exact: true })
      .click();
    await expect(main.getByRole("heading", { level: 2 }).first()).toHaveText(
      staff("settings.main.groups.basics"),
    );
    await expect(
      rail.getByRole("link", { name: staff("settings.main.shopPhotos.heading") }),
    ).toHaveCount(0);
  });

  test("a settings sub-page keeps the map beside it, and its own way back", async ({ page }) => {
    // The same rail stays beside the pane at desktop width and becomes a
    // horizontal section bar on a phone (ADR 20260827-clearwater-surface-language,
    // decision 6).
    await page.goto(`/shop/${SHOP}/settings/team`);
    const rail = page.getByRole("navigation", { name: staff("settings.main.rail.ariaLabel") });
    await expect(rail).toBeVisible();
    // Sub-route rows select by pathname — the half of the selection model the
    // scroll-spy must never touch.
    await expect(rail.getByRole("link", { name: "Team" })).toHaveAttribute("aria-current", "true");
    await expect(rail.locator('[aria-current="true"]')).toHaveCount(1);
    // The directory is beside the page, not inside it: `main` still holds only
    // the destination's own content.
    await expect(
      page.getByRole("main").getByRole("link", { name: "Export", exact: true }),
    ).toHaveCount(0);

    // Scoped to `main`: the nav's "Set up" group carries its own Settings
    // link, and this assertion is about the page's own eyebrow.
    await page
      .getByRole("main")
      .getByRole("link", { name: staff("settings.main.eyebrow"), exact: true })
      .click();
    await expect(page).toHaveURL(`/shop/${SHOP}/settings`);
    await expect(
      page.getByRole("heading", { level: 1, name: staff("settings.main.eyebrow"), exact: true }),
    ).toBeVisible();
    // The hub retains the same rail and shows the selected setting.
    await expect(
      page.getByRole("navigation", { name: staff("settings.main.rail.ariaLabel") }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Timezone", exact: true })).toBeVisible();
  });

  test("the selected settings destination stays visible when the viewport changes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`/shop/${SHOP}/settings/import`);
    // Change the viewport only once React owns the rail and it has moved its current
    // row into view, so the resize is all the poll below measures (#3640).
    const rail = await openSettingsRail(page);
    const selected = rail.locator('[aria-current="true"]');
    await expect(selected).toBeVisible();

    const visibleInRail = () =>
      selected.evaluate((row) => {
        const scroller = row.closest<HTMLElement>("[data-settings-rail-scroller]");
        if (!scroller) return false;
        const box = scroller.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        const fade = scroller.hasAttribute("data-more-below")
          ? 3 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
          : 0;
        return (
          rect.left >= box.left &&
          rect.right <= box.right &&
          rect.top >= box.top &&
          rect.bottom <= Math.min(box.bottom - fade, window.innerHeight)
        );
      });
    await expect.poll(visibleInRail).toBe(true);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(visibleInRail).toBe(true);
    await expect(selected).toHaveCSS("font-size", "16px");
  });

  test("a full-page screenshot leaves the rail where it settled", async ({ page }) => {
    // Chromium's full-page capture resets the rail's scroll box and fires a
    // window resize mid-shot. The rail answers that resize by revealing its row
    // again, so unless every unprompted reveal lands on the same place, the
    // shutter catches one position or the other: `settings-dive-site-import`
    // and `settings-export-file-grid` started one row apart between runs (#4703).
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/shop/${SHOP}/settings/import`);
    const scroller = (await openSettingsRail(page)).locator("[data-settings-rail-scroller]");
    const scrollTop = () => scroller.evaluate((box) => box.scrollTop);
    const settled = await scrollTop();
    expect(settled).toBeGreaterThan(0);
    await page.screenshot({ fullPage: true });
    expect(await scrollTop()).toBe(settled);
  });

  test("the phone uses the horizontal rail and returns to its selected setting", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/shop/${SHOP}/settings`);
    const rail = await openSettingsRail(page);
    await expect(rail.locator("[data-settings-rail-scroller]")).toBeVisible();
    await expect(
      rail.getByRole("button", { name: staff("settings.main.rail.ariaLabel") }),
    ).toHaveCount(0);
    await rail
      .getByRole("link", { name: staff("settings.main.units.heading"), exact: true })
      .click();
    await expect(
      page.getByLabel(staff("settings.main.units.depthLabel"), { exact: true }),
    ).toBeVisible();
    await expect(
      rail.getByRole("link", { name: staff("settings.main.units.heading"), exact: true }),
    ).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("heading", { name: "Timezone", exact: true })).toHaveCount(0);
    await rail.getByRole("link", { name: "Team", exact: true }).click();
    await expect(page).toHaveURL(`/shop/${SHOP}/settings/team`);
    await expect(page.getByRole("heading", { level: 1, name: "Team", exact: true })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Team", exact: true })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  test("back and forward restore the selected setting", async ({ page }) => {
    await page.goto(`/shop/${SHOP}/settings`);
    await openSettingsRow(page, "Units");
    await openSettingsRow(page, "Shop address");
    await page.goBack();
    await expect(
      page.getByLabel(staff("settings.main.units.depthLabel"), { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: staff("settings.main.rail.ariaLabel") })
        .getByRole("link", { name: staff("settings.main.units.heading"), exact: true }),
    ).toHaveAttribute("aria-current", "true");
    await page.goForward();
    await expect(
      page.getByRole("heading", { name: staff("settings.main.address.heading"), exact: true }),
    ).toBeVisible();
  });
});

/**
 * The two rows that *change the shop* rather than open a door. Both write a
 * `shops` column the per-test reset does not restore — it puts back three of
 * them and no others — so each takes a shop of its own (`privateShop`, ADR
 * 20260815-per-test-private-shops).
 *
 * They used to restore the setting in trailing steps, which is worse than it
 * looks: not a `finally`, so any failure before them left the whole worker's
 * shop sitting in `America/Cancun` and de-indexed from search, and every later
 * spec read departure times in the wrong zone.
 */
test.describe("settings that change the shop", () => {
  test.describe(() => {
    // Demo shops are always excluded; the editable listing policy belongs to a real shop.
    test.use({ privateShopDemo: false });

    test("a shop can take its public pages out of search, and put them back", async ({
      page,
      privateShop,
    }) => {
      // The mint and the live sign-in the fixture pays for are inside this
      // test's own budget.
      test.setTimeout(60_000);
      // Being listed used to be a consequence of signing up, with nothing to
      // say so and nothing to undo it (ADR 20260813-search-listing-is-a-choice).
      // The row states which way it is set at rest, and the switch round-trips.
      await page.goto(`/shop/${privateShop.slug}/settings`);
      await openSettingsRow(page, "Search listing");
      const listed = page.getByLabel(staff("settings.main.searchListing.label"));
      await expect(listed).toBeChecked();

      // Listed: the agent-facing availability document answers (issue #1427).
      expect((await page.request.get(`/s/${privateShop.slug}/availability.json`)).status()).toBe(
        200,
      );

      await listed.uncheck();
      await page.getByRole("button", { name: "Save" }).first().click();
      await expect(
        page.getByRole("status").filter({ hasText: "hidden from search engines" }),
      ).toBeVisible();
      await expect(page.getByLabel(staff("settings.main.searchListing.label"))).not.toBeChecked();
      // Hidden from search is hidden from an agent too: the document is a 404,
      // not an empty list (ADR 20260813-search-listing-is-a-choice).
      expect((await page.request.get(`/s/${privateShop.slug}/availability.json`)).status()).toBe(
        404,
      );

      // And back on again — the round trip is the claim, not the one-way switch.
      await page.getByLabel(staff("settings.main.searchListing.label")).check();
      await page.getByRole("button", { name: "Save" }).first().click();
      await expect(
        page.getByRole("status").filter({ hasText: "listed in search engines" }),
      ).toBeVisible();
      expect((await page.request.get(`/s/${privateShop.slug}/availability.json`)).status()).toBe(
        200,
      );
    });
  });

  test("the rail opens a setting's own page, and the save lands back on it", async ({
    page,
    privateShop,
  }) => {
    // J7. The rail is the map; a one-fact row opens where it is, and an
    // editor longer than about three fields is a page of its own (#1854) —
    // the shop profile is one.
    test.setTimeout(60_000);
    // From inside a setting: on the hub itself the page is the map.
    await page.goto(`/shop/${privateShop.slug}/settings/features`);
    const rail = await openSettingsRail(page);
    await rail.getByRole("link", { name: staff("settings.main.profile.heading") }).click();
    await expect(page).toHaveURL(new RegExp(`/shop/${privateShop.slug}/settings/profile$`));
    // The rail belongs to desktop; the profile and saved-page keyboard path
    // below exercise the phone after that real rail navigation has landed.
    await page.setViewportSize({ width: 390, height: 844 });

    const tagline = page.getByLabel(staff("settings.main.profile.tagline"));
    await expect(tagline).toBeVisible();
    const savedTagline = "Reef and wreck diving";
    await tagline.fill(savedTagline);
    await page.getByLabel(staff("settings.main.profile.welcomeText")).fill("Welcome, {diver}.");
    await page.getByLabel(staff("settings.main.profile.welcomeSigner")).fill("Ana");
    await page.getByRole("button", { name: staff("settings.main.profile.submit") }).click();

    // Saved, and the page comes back with its notice: the action's redirect
    // lands on the profile page rather than at the top of the hub.
    await expect(
      page.getByRole("status").filter({ hasText: staff("settings.main.notice.profileSaved") }),
    ).toBeVisible();
    await expect(page.getByLabel(staff("settings.main.profile.tagline"))).toHaveValue(savedTagline);

    // Opening the saved page in another tab keeps the unsaved draft in this
    // form, while the public route continues to show the last saved value.
    const draftTagline = "Unpublished draft";
    await tagline.fill(draftTagline);
    await page.getByLabel(staff("settings.main.profile.welcomeText")).fill("Draft welcome.");
    const savedPagePromise = page.context().waitForEvent("page");
    const savedPageLink = page.getByRole("link", {
      name: staffTranslator("en-US")("settings.main.profile.viewStorefront"),
      exact: true,
    });
    await savedPageLink.focus();
    await expect(savedPageLink).toBeFocused();
    await page.keyboard.press("Enter");
    const savedPage = await savedPagePromise;
    await expect(savedPage).toHaveURL(new RegExp(`/s/${privateShop.slug}$`));
    await expect(savedPage.getByText(savedTagline)).toBeVisible();
    await expect(savedPage.getByText("Welcome, {diver}.")).toBeVisible();
    await expect(savedPage.getByText("Ana", { exact: true })).toBeVisible();
    await expect(page.getByLabel(staff("settings.main.profile.welcomeText"))).toHaveValue(
      "Draft welcome.",
    );
    await expect(tagline).toHaveValue(draftTagline);
    await expect(
      page.getByText(staffTranslator("en-US")("settings.main.profile.brandPreview")),
    ).toBeVisible();
  });

  test("a shop can change the zone its whole schedule is read in", async ({
    page,
    privateShop,
  }) => {
    test.setTimeout(60_000);
    // Sign-up asked for a timezone once and nothing could change it
    // afterwards, so a shop that clicked past the picker read every departure
    // time, day header, and "sailing today" in US Eastern with no way out.
    await page.goto(`/shop/${privateShop.slug}/settings`);
    // The row states its current zone at rest; the picker waits behind it.
    await openSettingsRow(page, "Timezone");
    const zone = page.getByLabel("Timezone", { exact: true });
    await expect(zone).toHaveValue("America/New_York");

    await zone.selectOption("America/Cancun");
    await page.getByRole("button", { name: staff("settings.main.timezone.submit") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("settings.main.notice.timezoneSaved") }),
    ).toBeVisible();
    await expect(page.getByLabel("Timezone", { exact: true })).toHaveValue("America/Cancun");

    // And back, which is the other half of the claim: the picker is not a
    // one-way door a shop can strand itself behind.
    await page.getByLabel("Timezone", { exact: true }).selectOption("America/New_York");
    await page.getByRole("button", { name: staff("settings.main.timezone.submit") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("settings.main.notice.timezoneSaved") }),
    ).toBeVisible();
  });
});

test.describe("as divemaster", () => {
  signedInAs("divemaster");

  test("a divemaster does not reach the page at all", async ({ page }) => {
    // This used to check which *cards* a divemaster saw on the settings page.
    // The page itself is owner/manager work now — every card on it changes the
    // shop rather than the day — so the honest assertion is that they never
    // arrive, and are told why rather than silently teleported.
    await page.goto(`/shop/${SHOP}/settings`);

    await expect(page).toHaveURL(new RegExp(`/shop/${SHOP}(\\?|$)`));
    await expect(page.getByText(/managed by the owner or a manager/i)).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: staff("settings.main.rail.ariaLabel") }),
    ).toHaveCount(0);
  });
});
