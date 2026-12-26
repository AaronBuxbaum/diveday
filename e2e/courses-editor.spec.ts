import type { APIRequestContext, Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openIfClosed } from "./dom-helpers";
import { expect, makeActivitySafe, signedInAs, signedInAsOwner, test } from "./fixtures";
import { acceptAgeAttestation, e2eNow, openThreadStep } from "./helpers";
import { openRosterDetails, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import { findTripOnBoard, openTripTab } from "./trip-page-helpers";

const diverCopy = diverTranslator("en-US");
const staff = staffTranslator("en-US");

/** Open one of the editor's closed sections; their controls still post with the one Save. */
const openCourseSection = (page: Page, id: string) =>
  openIfClosed(page.locator(`details#${id}`).filter({ visible: true }));

/** The staff header's Search button also publishes `data-hydrated`, so a bare match fails strict mode. */
const editorHydrated = (page: Page) => page.locator('[data-hydrated="true"]:has([name="summary"])');

// A shop of its own: this flips `courses.is_active`, which the per-test reset
// does not put back.
test("a hidden course answers 404 to a bare URL, and opens from the editor's Preview", async ({
  page,
  privateShop,
}) => {
  // Several sequential navigations; same aggregate-cost reasoning as the
  // toggle-live test above.
  test.setTimeout(30_000);
  const publicUrl = `/s/${privateShop.slug}/courses/discover-scuba-diving`;
  // The button and the "Hidden from divers" line flip in place: wait on that, not a navigation.
  await page.goto(`/shop/${privateShop.slug}/courses/discover-scuba-diving/edit`);
  await page.getByRole("button", { name: staff("courses.edit.hideFromCatalog") }).click();
  await expect(page.getByText("Hidden from divers")).toBeVisible();

  // A real 404, not a 200 with a refusal in the payload: a 200 let a stranger tell drafts from unknown slugs.
  expect((await page.goto(publicUrl))?.status()).toBe(404);

  await page.goto(`/shop/${privateShop.slug}/courses/discover-scuba-diving/edit`);
  await page.getByRole("link", { name: staff("courses.edit.previewHidden") }).click();
  await expect(page).toHaveURL(/\/courses\/discover-scuba-diving\?preview=/);
  await expect(
    page.getByRole("heading", { name: "Discover Scuba Diving", level: 1 }),
  ).toBeVisible();

  // The preview link is a capability, not an authorisation: a stranger meets the page's live check.
  const previewed = page.url();
  await page.context().clearCookies();
  await page.goto(previewed);
  await expect(page.getByRole("heading", { name: "Discover Scuba Diving", level: 1 })).toHaveCount(
    0,
  );
  expect((await page.goto(publicUrl))?.status()).toBe(404);
});

/** `requireShopSurface` reads the shop off the session, so one shop's staffer cannot mint for another's draft. */
test("the preview route refuses to mint for a shop the staffer is not in", async ({
  page,
  privateShop,
}) => {
  // `page.request`: the refusals are body-less 404s that Chromium declines to paint.
  const mint = (path: string) => page.request.get(path);

  expect(
    (await mint(`/shop/${privateShop.slug}/courses/discover-scuba-diving/preview`)).status(),
  ).toBe(200);
  expect((await mint("/shop/blue-mantis/courses/discover-scuba-diving/preview")).status()).toBe(
    404,
  );
  expect(
    (await mint(`/shop/${privateShop.slug}/courses/never-minted-course/preview`)).status(),
  ).toBe(404);
});

test("the course editor exposes private-session pricing alongside standard pricing", async ({
  privateShop,
  page,
}) => {
  test.setTimeout(30_000);
  await page.goto(`/shop/${privateShop.slug}/courses/rescue-diver/edit`);
  await expect(page.getByLabel(staff("courses.edit.privatePriceLabel"))).toBeVisible();
});

// The editor posts its whole page, so a second tab would revert every section; this opens two.
test.describe("the course editor with two tabs open", () => {
  signedInAsOwner();

  test("a second tab's save is refused rather than reverting the first", async ({
    page,
    context,
  }) => {
    const url = "/shop/blue-mantis/courses/discover-scuba-diving/edit";
    const first = page;
    await first.goto(url);
    const summary = first.locator('[name="summary"]');
    await expect(summary).toBeVisible();

    const second = makeActivitySafe(await context.newPage());
    await second.goto(url);
    await expect(second.locator('[name="summary"]')).toBeVisible();

    await summary.fill("Saved by the first tab");
    await first.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
    await expect(first.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

    await second.locator('[name="summary"]').fill("Saved by the second tab");
    await second.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();

    await expect(
      second.getByRole("alert").filter({ hasText: "Somebody else changed this page" }),
    ).toBeVisible();
    // Refused rather than redirected, so what they typed stays in the box.
    await expect(second.locator('[name="summary"]')).toHaveValue("Saved by the second tab");

    await first.reload();
    await expect(first.locator('[name="summary"]')).toHaveValue("Saved by the first tab");
  });
});

// React's Activity holds three routes; past that the draft is evicted, so this walks four hops.
test.describe("the course editor over a wander through the app", () => {
  signedInAsOwner();

  test("keeps an unsaved edit through four other pages, and says it put it back", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const url = "/shop/blue-mantis/courses/discover-scuba-diving/edit";
    await page.goto(url);
    const summary = page.locator('[name="summary"]');
    await expect(summary).toBeVisible();
    // A keystroke before React attaches is a native event the dirty flag never hears.
    await editorHydrated(page).waitFor();
    await summary.fill("Half a thought, never saved");
    await expect(page.getByText("Unsaved changes in The pitch", { exact: true })).toBeVisible();

    // Two sidebar sections, then two search results; Today's name carries a badge, so it is matched by prefix.
    const goByBar = async (name: RegExp) => {
      await page
        .getByRole("navigation", { name: staff("shared.shopSections.navAriaLabel"), exact: true })
        .getByRole("link", { name })
        .click();
    };
    const goBySearch = async (name: string) => {
      await page
        .locator("header")
        .getByRole("button", { name: staff("shared.commandPalette.search") })
        .click();
      await page
        .getByRole("combobox", {
          name: staff("shared.commandPalette.comboboxAriaLabel"),
          exact: true,
        })
        .fill(name);
      await page
        .getByRole("option", { name: new RegExp(name) })
        .first()
        .click();
    };
    const settle = async () => {
      await page.waitForURL((candidate) => !candidate.pathname.endsWith("/edit"));
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    };
    await goByBar(/^Schedule$/);
    await settle();
    await goByBar(/^Today/);
    await settle();
    await goBySearch("Divers");
    await settle();
    await goBySearch("Crew schedule");
    await settle();

    await page
      .locator("header")
      .getByRole("button", { name: staff("shared.commandPalette.search") })
      .click();
    await page
      .getByRole("combobox", {
        name: staff("shared.commandPalette.comboboxAriaLabel"),
        exact: true,
      })
      .fill("Courses");
    await page
      .getByRole("option", { name: /Courses/ })
      .first()
      .click();
    await page.waitForURL(/\/courses$/);
    // Exact: a substring of the title also matches the "Schedule a session of" act beside it.
    await page.getByRole("link", { name: "Edit Discover Scuba Diving", exact: true }).click();
    await page.waitForURL(/\/edit/);

    await expect(page.locator('[name="summary"]')).toHaveValue("Half a thought, never saved");
    await expect(page.getByText("put back", { exact: false })).toBeVisible();
  });
});

test("writes a FAQ pair through two boxes and shows it to a diver", async ({
  privateShop,
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto(`/shop/${privateShop.slug}/courses/rescue-diver/edit`);
  await openCourseSection(page, "faq");
  await page.getByRole("button", { name: staff("courses.faq.addFaq") }).click();
  await page
    .getByLabel(/^Question \d+$/)
    .last()
    .fill("Do I need my own gear?");

  // The answer is required once its question has words.
  await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
  await expect(page.getByLabel(staff("courses.faq.answerLabel")).last()).toHaveJSProperty(
    "validity.valueMissing",
    true,
  );
  await expect(page.getByLabel(/^Question \d+$/).last()).toHaveValue("Do I need my own gear?");

  await page
    .getByLabel(staff("courses.faq.answerLabel"))
    .last()
    .fill("No — every rental is part of the fee.");
  await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
  await expect(page.getByRole("status")).toContainText(staff("courses.edit.noticeSaved"));

  await page.goto(`/s/${privateShop.slug}/courses/rescue-diver`);
  await page.getByText("Do I need my own gear?").click();
  await expect(page.getByText("No — every rental is part of the fee.")).toBeVisible();
});

// `privateShop`: it writes the course's own content (20261008-course-learning-materials).
test("a course's learning materials reach the student's thread, and staff tick them done", async ({
  privateShop,
  page,
  browser,
  workerBaseURL,
}) => {
  test.setTimeout(90_000);
  const slug = privateShop.slug;
  await page.goto(`/shop/${slug}/courses/open-water-diver/edit`);
  await openCourseSection(page, "learningMaterialsJson");
  await page.getByRole("button", { name: staff("courses.materials.add") }).click();
  await page
    .getByLabel(/^Material \d+$/)
    .last()
    .fill("Pool skills video");
  await page
    .getByLabel(staff("courses.materials.linkLabel"))
    .last()
    .fill("http://example.com/pool");
  await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
  await expect(page.getByText(staff("courses.edit.errorMaterialsLink"))).toBeVisible();

  await page
    .getByLabel(staff("courses.materials.linkLabel"))
    .last()
    .fill("https://example.com/pool");
  await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
  await expect(page.getByRole("status")).toContainText(staff("courses.edit.noticeSaved"));

  const diverContext = await browser.newContext({ baseURL: workerBaseURL });
  const diverPage = makeActivitySafe(await diverContext.newPage());
  await diverPage.goto(`/s/${slug}/courses/open-water-diver`);
  await diverPage
    .getByRole("link", { name: diverCopy("course.enrollOnThisDate") })
    .first()
    .click();
  await expect(diverPage.getByLabel("People", { exact: true })).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  const diver = `Mira ${e2eNow().getTime()}`;
  await diverPage.getByRole("textbox", { name: "Name" }).fill(diver);
  await diverPage
    .getByRole("textbox", { name: "Email" })
    .fill(`mira-${e2eNow().getTime()}@example.com`);
  await acceptAgeAttestation(diverPage);
  await diverPage
    .getByRole("button", { name: /^(Book (this seat|\d+ seats|the last seat)|Enroll)$/ })
    .click();
  await expect(diverPage).toHaveURL(/\/ready\//);

  await expect(
    diverPage.getByRole("heading", { name: diverCopy("notifications.courseMaterials.heading") }),
  ).toBeVisible();
  const material = diverPage.getByRole("link", { name: "Pool skills video" });
  await expect(material).toHaveAttribute("href", "https://example.com/pool");
  // The thread's URL is a bearer capability: a link out never carries it.
  await expect(material).toHaveAttribute("rel", /noreferrer/);
  await expect(diverPage.getByText(diverCopy("ready.materialsDone"))).toHaveCount(0);

  const trip = await findTripOnBoard(page, slug, /Open Water Diver — three-day course/);
  await trip.click();
  await openTripTab(page, "Trip");
  const row = await rosterRow(page, diver);
  await openRosterDetails(row);
  await expect(
    row.getByRole("button", { name: staff("trips.roster.materialsMarkDone"), exact: true }),
  ).toBeVisible();
  await row.getByRole("button", { name: staff("trips.roster.materialsMarkDone") }).click();
  await expect(page.getByText(staff("trips.notices.materialsSaved"))).toBeVisible();
  await expect(
    row.getByRole("button", { name: staff("trips.roster.materialsMarkDone"), exact: true }),
  ).toHaveCount(0);
  await expect(row.getByText(/^Materials done ·/)).toBeVisible();

  await diverPage.reload();
  await expect(diverPage.getByText(diverCopy("ready.materialsDone"))).toBeVisible();
  await expect(diverPage.getByRole("link", { name: "Pool skills video" })).toBeVisible();
  await diverContext.close();
});

// `privateShop`: it writes the course's own row.
test("a course that includes its gear asks the student for sizes, not money", async ({
  privateShop,
  page,
  browser,
  workerBaseURL,
}) => {
  test.setTimeout(60_000);
  const slug = privateShop.slug;
  await page.goto(`/shop/${slug}/courses/open-water-diver/edit`);
  await expect(editorHydrated(page)).toBeVisible();
  await page.getByRole("checkbox", { name: staff("courses.edit.gearIncludedLabel") }).check();
  // A deliberately partial kit, independent of the demo's full-kit default.
  const includedKinds = page.getByTestId("course-included-kinds");
  await expect(includedKinds.getByRole("checkbox")).not.toHaveCount(0);
  for (const checkbox of await includedKinds.getByRole("checkbox").all()) {
    await checkbox.uncheck();
  }
  for (const kind of ["bcd", "regulator", "weights"]) {
    await includedKinds.locator(`input[value="${kind}"]`).check();
  }
  await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
  await expect(page.getByRole("status")).toContainText(staff("courses.edit.noticeSaved"));
  await page.reload();
  await expect(
    page.getByRole("checkbox", { name: staff("courses.edit.gearIncludedLabel") }),
  ).toBeChecked();

  const diverContext = await browser.newContext({ baseURL: workerBaseURL });
  const diverPage = makeActivitySafe(await diverContext.newPage());
  await diverPage.goto(`/s/${slug}/courses/open-water-diver`);
  await diverPage
    .getByRole("link", { name: diverCopy("course.enrollOnThisDate") })
    .first()
    .click();
  await expect(diverPage.getByLabel("People", { exact: true })).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await diverPage.getByRole("textbox", { name: "Name" }).fill(`Tove ${e2eNow().getTime()}`);
  await diverPage
    .getByRole("textbox", { name: "Email" })
    .fill(`tove-${e2eNow().getTime()}@example.com`);
  await acceptAgeAttestation(diverPage);
  await diverPage
    .getByRole("button", { name: /^(Book (this seat|\d+ seats|the last seat)|Enroll)$/ })
    .click();
  await expect(diverPage).toHaveURL(/\/ready\//);

  const gear = await openThreadStep(diverPage, "gear");
  await expect(
    gear.getByText(/^Your scuba unit \(BCD, regulator, tank, weights\) comes with the course\./),
  ).toBeVisible();
  await expect(gear.getByText(/Estimated rental/)).toHaveCount(0);
  await expect(gear.getByRole("checkbox", { name: /^Mask/ })).toHaveCount(0);
  await expect(diverPage.getByText(/^Scuba unit \(BCD, regulator, tank, weights\)$/)).toBeVisible();
  await expect(diverPage.getByText("Snorkel", { exact: true })).toBeVisible();
  await diverContext.close();
});

/** The demo's forms carry the shop's words, so each test first adds one named and not yet written. */
async function addUnwordedForm(request: APIRequestContext) {
  await seedFacts(request, ["unwordedCourseForm"]);
}

test.describe("the agency-wording notice on the course roster", () => {
  test.describe("for an owner", () => {
    signedInAsOwner();
    test("says what is missing and opens the first course's Forms", async ({ page, request }) => {
      await addUnwordedForm(request);
      await page.goto("/shop/blue-mantis/courses");
      const notice = page.getByText(/needs? (its|their) agency form wording/);
      await expect(notice).toBeVisible();
      await expect(page.getByRole("link", { name: /^Start with / })).toHaveAttribute(
        "href",
        /\/shop\/blue-mantis\/courses\/[^/]+\/edit#forms$/,
      );
    });
  });

  test.describe("for a divemaster", () => {
    signedInAs("divemaster");
    test("says what is missing and offers no door into a Forms section they cannot see", async ({
      page,
      request,
    }) => {
      await addUnwordedForm(request);
      await page.goto("/shop/blue-mantis/courses");
      await expect(page.getByText(/needs? (its|their) agency form wording/)).toBeVisible();
      await expect(page.getByRole("link", { name: /^Start with / })).toHaveCount(0);
    });
  });
});
