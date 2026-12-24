import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openSection, section, waitForCatalogControl } from "./dive-sites-steps";
import { expect, signedInAsOwner, test } from "./fixtures";

const diver = diverTranslator("en-US");
const staffCopy = staffTranslator("en-US");

// Signed in through the worker's cached owner session, not the form, to save the test's budget.
test.describe("an owner's own library", () => {
  signedInAsOwner();

  test("a shop writes its own landmarks and picks its own field guide", async ({ page }) => {
    await page.goto("/shop/blue-mantis/dive-sites");
    // Pickles Reef is the seeded site with an empty field guide, like a real shop's new site.
    await page
      .getByRole("link", { name: /Pickles Reef/ })
      .first()
      .click();
    await page.waitForURL(/\/dive-sites\/[0-9a-f-]{36}/);

    // The card is a preview, not a form: its words are DiveDay's, resolved for each reader. The shop
    // chooses which faces and in what order.
    const guide = section(page, "field-guide");
    await openSection(page, "field-guide");
    await page.getByLabel(staffCopy("diveSites.form.fieldGuide.searchLabel")).fill("Hogfish");
    await page
      .getByRole("button", { name: staffCopy("diveSites.form.fieldGuide.add"), exact: true })
      .click();
    await expect(guide.getByText("Pez perro")).toHaveCount(0);
    await expect(guide.getByText("Hogfish")).toBeVisible();
    await expect(guide.getByText(diver("marineLife.kinds.reefFish"))).toBeVisible();
    await expect(guide.getByRole("textbox", { name: "Category" })).toHaveCount(0);

    // A species DiveDay has no words for is refused rather than added blank; the ask lands in
    // `marine_life_requests`.
    await page
      .getByLabel(staffCopy("diveSites.form.fieldGuide.searchLabel"))
      .fill("Pygmy seahorse");
    await page
      .getByRole("button", { name: staffCopy("diveSites.form.fieldGuide.add"), exact: true })
      .click();
    await expect(guide.getByText(/Not in DiveDay’s catalog/)).toBeVisible();
    await page
      .getByRole("button", { name: staffCopy("diveSites.form.fieldGuide.requestSpecies") })
      .click();
    await expect(guide.getByText(/we have noted Pygmy seahorse/)).toBeVisible();

    // Pickles Reef ships with two landmarks, so the new one is `.last()`, here and after the save.
    await openSection(page, "landmarks");
    await page.getByRole("button", { name: staffCopy("diveSites.form.landmarks.add") }).click();
    const landmarks = section(page, "landmarks");
    await landmarks
      .getByRole("textbox", { name: staffCopy("diveSites.form.landmarks.nameLabel") })
      .last()
      .fill("The barrel casks");
    await landmarks
      .getByRole("textbox", { name: staffCopy("diveSites.form.landmarks.noteLabel") })
      .last()
      .fill("Cement that hardened in its barrels and outlasted the ship.");
    await landmarks
      .getByLabel(staffCopy("diveSites.form.landmarks.kindLabel"))
      .last()
      .selectOption("reefHistory");

    await page.getByRole("button", { name: staffCopy("diveSites.form.save"), exact: true }).click();
    await expect(page.getByText(staffCopy("diveSites.edit.savedNotice"))).toBeVisible();

    // Round-trips: the species and landmark come back, and the refused one never landed.
    await openSection(page, "field-guide");
    await expect(guide.getByText("Hogfish")).toBeVisible();
    await expect(guide.getByText(/Pygmy seahorse/)).toHaveCount(0);
    await openSection(page, "landmarks");
    await expect(
      landmarks
        .getByRole("textbox", { name: staffCopy("diveSites.form.landmarks.nameLabel") })
        .last(),
    ).toHaveValue("The barrel casks");
    await expect(
      landmarks.getByLabel(staffCopy("diveSites.form.landmarks.kindLabel")).last(),
    ).toHaveValue("reefHistory");
  });

  test("a template can be read in full before it is imported", async ({ page }) => {
    // The catalog is reached through the door at the library ledger's tail (ADR 20260827-the-shops-shelves).
    await page.goto("/shop/blue-mantis/dive-sites");
    await waitForCatalogControl(page);
    await page
      .getByRole("link", { name: staffCopy("diveSites.list.viewCatalog"), exact: true })
      .click();
    await expect(page).toHaveURL(/\/dive-sites\?view=catalog$/);
    // This template carries a cert gate and a field guide. Its row is the preview door; in the narrow
    // column the link's midpoint falls inside the Import button, so click the title end.
    await page.getByRole("link", { name: "Eagle Wreck", exact: true }).click({
      position: { x: 24, y: 20 },
    });
    await page.waitForURL(/template=eagle-wreck/);

    await expect(page.getByRole("heading", { name: "Eagle Wreck", level: 1 })).toBeVisible();
    await expect(
      page.getByText(staffCopy("shared.readiness.certificationLevels.advanced_open_water")),
    ).toBeVisible();
    await expect(page.getByText("Wheelhouse and mast")).toBeVisible();
    await expect(
      page.getByRole("img", { name: diver("marineLife.species.goliath-grouper.name") }),
    ).toBeVisible();

    await page
      .getByRole("button", { name: staffCopy("diveSites.catalog.importToLibrary") })
      .click();
    await page.waitForURL(/\/dive-sites\/[0-9a-f-]{36}/);
    // The field guide came with it.
    await openSection(page, "field-guide");
    await expect(
      page
        .locator('fieldset:has-text("Field guide")')
        .getByText(diver("marineLife.species.goliath-grouper.name")),
    ).toBeVisible();

    // The site is now a row in the shop's own ledger, under the template's difficulty.
    await page.getByRole("main").getByRole("link", { name: "Dive sites", exact: true }).click();
    await expect(page).toHaveURL(/\/dive-sites$/);
    const row = page.getByRole("link", { name: "Eagle Wreck", exact: true });
    await expect(row).toHaveCount(1);
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: staffCopy("diveSites.form.difficultyLevels.advanced"),
      }),
    ).toBeVisible();
    // Above the Open Water floor, so the row says so (`SiteLibraryLedger.test.tsx` pins the rest).
    await expect(page.getByText(/Advanced Open Water/).first()).toBeVisible();
  });
});

/** Read an exported `dive_sites.csv` back into the library, on a shop of its own: the reset does not restore the library. */
test("staff read a dive_sites.csv back into the library", async ({ page, privateShop }) => {
  const copy = staffTranslator("en-US");
  await page.goto(`/shop/${privateShop.slug}/settings/import?what=dive-sites`);
  await expect(
    page
      .getByRole("navigation", { name: staffCopy("settings.import.tabs.label") })
      .getByRole("link", { name: staffCopy("gear.import.existing.sites") }),
  ).toHaveAttribute("aria-current", "page");

  // A subset of the bundle's columns: only `name` is required, and a missing column blanks nothing.
  await page.locator('input[type="file"]').setInputFiles({
    name: "dive_sites.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "name,location_name,description,difficulty_level,requires_nitrox\n" +
        '"Lantern Wall","Outer Bank","A wall that starts at eighteen meters.",advanced,true\n',
    ),
  });
  await page.getByRole("button", { name: copy("gear.import.existing.review") }).click();
  await page.getByRole("button", { name: `${copy("gear.import.existing.submit")} (1)` }).click();
  await expect(page.getByText(copy("gear.import.existing.result"))).toBeVisible();
  await expect(
    page.getByText(copy("gear.import.existing.created"), { exact: true }).locator(".."),
  ).toContainText("1");

  // A new upload clears the previous result and requires its own review.

  // The field guide travels in a second file and joins on the sites file's id; a species DiveDay no
  // longer lists is counted, never stored.
  const siteId = "3f0b6a2e-9c41-4d7e-8f15-2a6c9b1d4e70";
  await page.locator('input[type="file"]').setInputFiles([
    {
      name: "dive_sites.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`id,name\n${siteId},"Seahorse Garden"\n`),
    },
    {
      name: "dive_site_creatures.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        `dive_site_id,position,catalog_slug\n${siteId},0,green-moray\n${siteId},1,kraken\n`,
      ),
    },
  ]);
  await page.getByRole("button", { name: copy("gear.import.existing.review") }).click();
  await page.getByRole("button", { name: `${copy("gear.import.existing.submit")} (2)` }).click();
  await expect(page.getByText(copy("gear.import.existing.result"))).toBeVisible();
  await expect(
    page.getByText(copy("gear.import.existing.guides"), { exact: true }).locator(".."),
  ).toContainText("1");
  await expect(
    page.getByRole("link", { name: copy("gear.import.existing.correction") }),
  ).toBeVisible();

  // A file with a column the export never wrote is refused whole: reading it would lose a fact.
  await page.locator('input[type="file"]').setInputFiles({
    name: "dive_sites.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name,house_reef_rating\nSomewhere Else,5\n"),
  });
  await expect(
    page.getByRole("button", { name: copy("gear.import.existing.review") }),
  ).toBeDisabled();
  await expect(page.getByText(copy("gear.import.existing.mappingRequired"))).toBeVisible();
  await page.goto(`/shop/${privateShop.slug}/dive-sites`);
  await expect(page.getByText("Lantern Wall", { exact: true })).toBeVisible();
  await expect(page.getByText("Somewhere Else")).toHaveCount(0);
});

test("map labels keep saved site text literal and details navigation works", async ({
  page,
  privateShop,
}) => {
  const name = "Z Reef <img src=x onerror=alert(1)>";
  const subtitle = "<b onmouseover=alert(2)>Bank</b>";
  await page.goto(`/shop/${privateShop.slug}/dive-sites/new`);
  await page.getByLabel(staffCopy("diveSites.form.nameLabel")).fill(name);
  await page
    .getByRole("textbox", { name: staffCopy("diveSites.form.locationLabel") })
    .fill(subtitle);
  // Kept apart from the seeded Keys cluster; clustered text is covered in SiteMap.test.
  await openSection(page, "forecast");
  await page.getByLabel(staffCopy("diveSites.form.latitudeLabel")).fill("25.30");
  await page.getByLabel(staffCopy("diveSites.form.longitudeLabel")).fill("-80.00");
  await page.getByRole("button", { name: staffCopy("diveSites.form.save"), exact: true }).click();
  await page.waitForURL(/\/dive-sites\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  const detailsUrl = page.url();

  await page.goto(`/shop/${privateShop.slug}/dive-sites`);
  const marker = page.locator(".leaflet-site-marker").getByRole("button", { name, exact: true });
  await expect(marker).toBeVisible();
  const popup = page.locator(".leaflet-popup-content");
  // Check the shop before another site's popup auto-pan moves the viewport.
  const shopMarker = page.locator('.leaflet-shop-marker [role="img"]').first();
  await expect(shopMarker).toHaveAccessibleName(/\S/);
  await shopMarker.focus();
  await expect(page.locator(".leaflet-shop-tooltip")).toBeVisible();
  await shopMarker.click();
  await expect(popup).toHaveCount(0);
  await marker.focus();
  await marker.press("Enter");
  await expect(marker).toHaveClass(/ring-4/);
  await expect(popup).toHaveCount(1);
  await expect(popup.getByText(name, { exact: true })).toBeVisible();
  await expect(popup.getByText(subtitle, { exact: true })).toHaveCount(0);
  await expect(popup.locator("img, b, [onerror], [onmouseover]")).toHaveCount(0);
  await page.getByRole("button", { name: "Close popup" }).click();
  await expect(popup).toHaveCount(0);
  await expect(marker).not.toHaveClass(/ring-4/);
  await marker.focus();
  await marker.press("Space");
  await expect(popup).toHaveCount(1);
  await popup
    .getByRole("link", { name: staffTranslator("en-US")("diveSites.map.openSite") })
    .click();
  await page.waitForURL(detailsUrl);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
});
