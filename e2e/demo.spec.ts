import { DEMO_SHOP_BRAND } from "../src/db/seed/shop-brand";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { parseBrandBadges } from "../src/lib/shop-setup/brand";
import { expect, settleStaffHydration, test } from "./fixtures";
import { openSettingsRow, STAFF_DAY_HEADING } from "./helpers";
import { mintOnboardFormPath } from "./setup-link";

const diverCopy = diverTranslator("en-US");

test("landing demo CTA drops a visitor into the staff shop", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: diverCopy("marketing.common.tryDemo") })
    .first()
    .click();

  await expect(page).toHaveURL(/\/shop/);
  await expect(page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING })).toBeVisible();
  // The CTA navigates by click, not goto, so nothing has waited for React yet;
  // the dismiss click below is a no-op on a page that has not hydrated.
  await settleStaffHydration(page);
  // The demo banner rides above every /shop surface.
  await expect(page.getByText(diverCopy("demo.shopLabel"))).toBeVisible();

  // **No credential pair anywhere in the chrome** (issue #806; visual review
  // 2026-10-24, A41). The fallback sign-in lives in the demo docs, not in a
  // banner a prospective buyer reads inside the product. The warning that
  // earns its place stays.
  await expect(page.getByText(/Do not enter real customer details/)).toBeVisible();
  await expect(page.getByText(/Session expired/)).toHaveCount(0);

  const copy = diverTranslator("en-US");
  const starts = page.getByRole("region", { name: copy("demo.startTitle") });
  await expect(starts).toBeVisible();
  const dismiss = page.getByRole("button", { name: copy("demo.dismissStarts") });
  const dismissBox = await dismiss.boundingBox();
  expect(dismissBox).not.toBeNull();
  expect(dismissBox?.width).toBeGreaterThanOrEqual(44);
  expect(dismissBox?.height).toBeGreaterThanOrEqual(44);
  // Pointer input posts session activity, and Today initializes its catch-up
  // cursor with a separate action. Wait for the dismissal’s one-shop argument.
  const staffPath = new URL(page.url()).pathname;
  const shopSlug = staffPath.split("/")[2];
  if (!shopSlug) throw new Error("Demo shop slug missing");
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      Boolean(response.request().headers()["next-action"]) &&
      new URL(response.url()).pathname === staffPath &&
      response.request().postData() === JSON.stringify([shopSlug]) &&
      response.ok(),
  );
  await dismiss.click();
  await expect(starts).toHaveCount(0);
  await saved;
  await page.reload();
  await expect(starts).toHaveCount(0);

  // The picker is a popover of one row per role, the one in force reading
  // "Current"; Escape closes it and hands focus back to its button.
  const trigger = page.getByRole("button", { name: /^Switch role/ });
  await trigger.click();
  const picker = page.locator("#demo-role-picker");
  await expect(picker.getByText(diverCopy("demo.current"), { exact: true })).toBeVisible();
  await expect(picker.getByText(/Session expired|password/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("a new demo shows its example brand and images in settings", async ({ page }) => {
  test.setTimeout(60_000);
  const staff = staffTranslator("en-US");
  const diver = diverTranslator("en-US");
  await page.goto("/");
  await page
    .getByRole("button", { name: diverCopy("marketing.common.tryDemo") })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING })).toBeVisible();
  const slug = new URL(page.url()).pathname.split("/")[2];
  if (!slug) throw new Error("Demo shop slug missing");
  await page.goto(`/shop/${slug}/settings/profile`);
  await expect(page.getByText(staff("settings.main.profile.demoBadgesHint"))).toBeVisible();
  const badges = parseBrandBadges([...DEMO_SHOP_BRAND.brandBadges]);
  expect(badges).toHaveLength(DEMO_SHOP_BRAND.brandBadges.length);
  for (const code of badges) {
    await expect(
      page.getByRole("checkbox", { name: staff(`settings.main.profile.badgeLabels.${code}`) }),
    ).toBeChecked();
  }
  await expect(
    page.getByRole("checkbox", { name: staff("settings.main.profile.removeLogo") }),
  ).toHaveCount(1);
  for (const label of [
    staff("settings.main.profile.removeLogo"),
    staff("settings.main.profile.removeHero"),
  ]) {
    const photo = page.getByRole("checkbox", { name: label }).locator("..").locator("img");
    await photo.scrollIntoViewIfNeeded();
    await expect
      .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
  }
  await expect(
    page.getByRole("checkbox", { name: staff("settings.main.profile.removeHero") }),
  ).toHaveCount(1);
  await page.goto(`/shop/${slug}/settings`);
  await openSettingsRow(page, staff("settings.main.shopPhotos.heading"));
  await expect(
    page.getByRole("checkbox", { name: staff("settings.main.shopPhotos.remove") }),
  ).toHaveCount(DEMO_SHOP_BRAND.shopfrontPhotoUrls.length);
  const photos = page.getByRole("checkbox", { name: staff("settings.main.shopPhotos.remove") });
  for (const checkbox of await photos.all()) {
    const photo = checkbox.locator("..").locator("img");
    await photo.scrollIntoViewIfNeeded();
    await expect
      .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
  }
  await page.goto(`/s/${slug}`);
  await expect(page.getByRole("heading", { name: diver("schedule.boatsHeading") })).toBeVisible();
  const boatPhotos = page
    .getByRole("region", { name: diver("schedule.boatsHeading") })
    .locator("img");
  await expect(boatPhotos).toHaveCount(2);
  for (const photo of await boatPhotos.all()) {
    await photo.scrollIntoViewIfNeeded();
    await expect
      .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
  }
  await expect(page.getByText(diver("brand.badges.padi_5_star"))).toBeVisible();
});

for (const start of [
  { key: "demo.startDesk", destination: /\/shop\/[^/]+\/trips\/[^/?]+$/ },
  { key: "demo.startCaptain", destination: /\/shop\/[^/]+\/trips\/[^/?]+\/manifest$/ },
  { key: "demo.startDiver", destination: /\/s\/[^/?]+$/ },
] as const) {
  test(`demo starting place ${start.key} opens its working screen`, async ({ page }) => {
    await page.goto("/");
    const openedAt = performance.now();
    await page
      .getByRole("button", { name: diverCopy("marketing.common.tryDemo") })
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING })).toBeVisible();
    test.info().annotations.push({
      type: "demo-open-ms",
      description: String(Math.round(performance.now() - openedAt)),
    });
    await page.getByRole("button", { name: diverTranslator("en-US")(start.key) }).click();
    await expect(page).toHaveURL(start.destination);
    await expect(page.getByText(diverCopy("demo.shopLabel"), { exact: true })).toBeVisible();
  });
}

test("demo role switcher moves from owner to instructor and back", async ({ page }) => {
  // Minting the demo shop is the cost, not a wait: the trace on 2026-10-24 put
  // the mint at 6s and the per-test reset at 4.2s before the first switch, and
  // the two switches at 2.5s each; it timed out at 15.0s on the second. Split,
  // each half would mint its own shop.
  test.setTimeout(30_000);
  await page.goto("/");
  await page
    .getByRole("button", { name: diverCopy("marketing.common.tryDemo") })
    .first()
    .click();
  // The homepage mockup also says “Demo shop”; wait for the real staff
  // destination before using that text as the banner assertion.
  await expect(page).toHaveURL(/\/shop\/[^/?]+\/?$/);
  await expect(page.getByText(diverCopy("demo.shopLabel"))).toBeVisible();
  await expect(page.locator("p", { hasText: /Viewing as/ })).toContainText(
    diverCopy("demo.roles.owner.title"),
  );

  // Switch to the instructor seeded in this shop, then back to the owner.
  await page.getByRole("button", { name: /^Switch role/ }).click();
  await page.getByRole("button", { name: "Switch to Instructor" }).click();
  await expect(page.locator("p", { hasText: /Viewing as/ })).toContainText(
    diverCopy("demo.roles.instructor.title"),
  );
  // The banner updates with the layout, before the instructor's Today has
  // streamed in; switching back mid-stream raced that navigation. A visitor
  // switches back from a page, so the test does too.
  await expect(page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING })).toBeVisible();

  await page.getByRole("button", { name: /^Switch role/ }).click();
  await page.getByRole("button", { name: "Switch to Owner" }).click();
  await expect(page.locator("p", { hasText: /Viewing as/ })).toContainText(
    diverCopy("demo.roles.owner.title"),
  );
});

// The homepage's pre-entry role picker is deliberately gone: it put five more
// controls in the hero (nine total — decision overload for a first-time
// buyer), duplicating the in-app role switcher one click away. Role-by-role
// exploration is covered by the switcher test above; the diver preview is the
// online booking page's own demo door, which opens the demo as a diver on the
// shop's public schedule (see marketing-product.spec.ts).

test("an onboarded shop is a real shop, not demo mode", async ({ page }) => {
  // Unique per run: an onboarded shop is a real shop, so nothing ever clears it —
  // not the per-test reset, not `purgeMintedDemoShops` — and a fixed slug
  // collides with itself the moment the same database sees this spec twice.
  // `Date.now()` is the runner's real clock; `e2eNow()` is the fleet's frozen
  // instant and would produce the same string every run.
  const slug = `coral-cove-e2e-${Date.now()}-${process.pid}`;
  await page.goto(await mintOnboardFormPath(page));
  await page.locator('input[name="shopName"]').filter({ visible: true }).fill("Coral Cove Divers");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(slug);
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Riva Okonkwo");
  await page
    .locator('input[name="ownerEmail"]')
    .filter({ visible: true })
    .fill(`riva-${slug}@coralcove.example`);
  await page
    .locator('input[name="ownerPassword"]')
    .filter({ visible: true })
    .fill("owner-pass-123");
  // A real shop is never seeded — there's no sample-data option to toggle. It
  // starts clean and must not be a demo playground (ADR 20260724).
  await page.getByRole("button", { name: diverCopy("account.onboard.submit") }).click();

  await expect(page).toHaveURL(new RegExp(`/shop/${slug}`));
  // An onboarded shop is a real shop: no Demo shop banner, no destructive reset.
  await expect(page.getByText(diverCopy("demo.shopLabel"))).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reset demo data" })).toHaveCount(0);
});
