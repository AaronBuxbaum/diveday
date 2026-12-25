import { staffTranslator } from "../src/i18n/staff-messages";
import { offlineCopySaved, openDeckDetails } from "./deck-helpers";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { seedFacts } from "./shop-facts";
import { openTripFromBoard, openTripTab } from "./trip-page-helpers";
import { eveningAnswer } from "./wire-shapes";

const staff = staffTranslator("en-US");

signedInAsOwner();

/**
 * **The boat says where it is** — ADR 20260904-reef-all-the-way-down, decision
 * 2, Budget rule 4.
 *
 * One tap at the rail reaches the shop home's station chip and every diver's
 * link. The storefront no longer publishes a boat's stage to a visitor who is
 * not signed in: the public live line was cut with follow-the-boat (ADR
 * 20261001-logbook, decision 7), so this also holds the public schedule to
 * saying nothing about it.
 */
test("a tap on the manifest reaches the home and stays off the public schedule", async ({
  page,
}) => {
  // Board → trip → manifest, one write, then two more full page reads.
  test.setTimeout(45_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await offlineCopySaved(page);
  await openDeckDetails(page);

  const headingIn = page.getByRole("button", { name: "Heading in", exact: true });
  await headingIn.click();
  // The strip's own pressed state is the crew's receipt, and it is what the
  // server sent back rather than an optimistic paint.
  await expect(headingIn).toHaveAttribute("aria-pressed", "true");

  // The home's station card wears the same word as its pill, the manifest
  // strip's own word, with "since 9:42 AM" beside it (UX review 2026-10-10,
  // item 1). Scoped to this departure's card, the innermost list item that
  // holds its title link.
  await page.goto("/shop/blue-mantis");
  const station = page
    .locator("li")
    .filter({ has: page.getByRole("link", { name: /Two-Tank Reef — Molasses & French/ }) })
    .last();
  await expect(station.getByText("Heading in", { exact: true })).toBeVisible();
  await expect(station.getByText(/^since \d/)).toBeVisible();

  const visitor = await page.context().browser()?.newContext();
  if (!visitor) throw new Error("no browser to open a signed-out context with");
  try {
    const publicPage = makeActivitySafe(await visitor.newPage());
    await publicPage.goto(`${page.url().split("/shop/")[0]}/s/blue-mantis`);
    // The page's own heading is the signal that it rendered; the absence
    // below is then a real absence rather than an unloaded page.
    await publicPage.getByRole("heading", { level: 1 }).first().waitFor();
    await expect(publicPage.getByText(/is heading in\./)).toHaveCount(0);
  } finally {
    await visitor.close();
  }
});

for (const width of [390, 1280]) {
  test(`a counted overdue boat stays out until Home is recorded at ${width}px`, async ({
    page,
    request,
  }) => {
    test.setTimeout(45_000); // Two stage writes and full Today/roster reads at each width.
    await page.setViewportSize({ width, height: 844 });
    const t = staffTranslator("en-US");
    const { evening } = await seedFacts(request, [{ name: "evening", heads: "closed" }]);
    const id = eveningAnswer.parse(evening).departures[0]?.id;
    if (!id) throw new Error("the evening fixture moved no departures");
    const tripPath = `/shop/blue-mantis/trips/${id}`;
    const station = page
      .getByRole("listitem")
      .filter({ has: page.locator(`a[href="${tripPath}"]`) });
    await page.goto("/shop/blue-mantis");
    await expect(
      station.getByText(t("closeout.departures.status.all_home"), { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: staff("closeout.takings.heading") }),
    ).toBeVisible();
    await page.goto(`${tripPath}/manifest`);
    await offlineCopySaved(page);
    await openDeckDetails(page);
    const underway = page.getByRole("button", { name: "Underway", exact: true });
    await underway.click();
    await expect(underway).toHaveAttribute("aria-pressed", "true");
    await page.goto(tripPath);
    // The trip opens on On the water: the crew's Underway tap moved its clock.
    await expect(page.locator('[data-trip-phases] a[data-phase="water"]')).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.goto("/shop/blue-mantis");
    await expect(
      station.getByText(t("closeout.departures.status.still_out"), { exact: true }),
    ).toBeVisible();
    await expect(
      station.getByText(t("closeout.departures.status.all_home"), { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("region", { name: staff("closeout.takings.heading") })).toHaveCount(
      0,
    );
    await page.reload();
    await expect(
      station.getByText(t("closeout.departures.status.still_out"), { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: `test-results/counted-boat-still-out-${width}.png`,
      fullPage: true,
    });
    await page.goto(`${tripPath}/manifest`);
    await offlineCopySaved(page);
    await openDeckDetails(page);
    await expect(underway).toHaveAttribute("aria-pressed", "true");
    const home = page
      .locator('form:has(input[name="stage"][value="home"])')
      .getByRole("button", { name: "Home", exact: true });
    await home.click();
    await expect(home).toHaveAttribute("aria-pressed", "true");
    await page.goto("/shop/blue-mantis");
    await expect(
      station.getByText(t("closeout.departures.status.all_home"), { exact: true }),
    ).toBeVisible();
  });
}
