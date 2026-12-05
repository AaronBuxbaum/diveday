import type { APIRequestContext, Page } from "@playwright/test";
import { expect, makeActivitySafe, signedInAs, signedInAsOwner, test } from "./fixtures";
import {
  acceptAgeAttestation,
  e2eNow,
  findTripOnBoard,
  openIfClosed,
  openRosterDetails,
  openThreadStep,
  openTripTab,
  rosterRow,
} from "./helpers";
import { seedFacts } from "./shop-facts";

/**
 * Open one of the course editor's closed sections (visual review 2026-10-24,
 * A11): pitch, pricing, at a glance and the day-by-day stand open; the rest are
 * closed rows whose controls still post with the one Save.
 */
const openCourseSection = (page: Page, id: string) =>
  openIfClosed(page.locator(`details#${id}`).filter({ visible: true }));

/**
 * **The course editor's own hydration flag**, not "whatever carries
 * `data-hydrated`". The staff header's Search button publishes the same flag
 * (#2366), so a bare `[data-hydrated]` matches two elements and fails strict
 * mode. The guard's wrapper is the one that holds the editor's fields.
 */
const editorHydrated = (page: Page) => page.locator('[data-hydrated="true"]:has([name="summary"])');

/**
 * **A hidden course is a 404, and the editor is the door that still opens it**
 * (issue #1735).
 *
 * Course slugs are minted from a shared template catalogue, so while the edge
 * refused only slugs that named nothing, the status line separated a draft
 * (200, with the shop's refusal streamed under it) from a slug that never
 * existed (404) — and a stranger with a dozen guesses read a shop's
 * unpublished drafts off it. The previewer is told apart by what they carry.
 *
 * A shop of its own: this flips `courses.is_active`, which the per-test reset
 * does not put back.
 */
test("a hidden course answers 404 to a bare URL, and opens from the editor's Preview", async ({
  page,
  privateShop,
}) => {
  // Several sequential navigations; same aggregate-cost reasoning as the
  // toggle-live test above.
  test.setTimeout(30_000);
  const publicUrl = `/s/${privateShop.slug}/courses/discover-scuba-diving`;
  // Hiding is the editor's own rare act, below the save bar — the roster has
  // no per-row toggle. The button's word and the header's "Hidden from
  // divers" line flip in place, so that is the wait — never a navigation
  // straight off the click.
  await page.goto(`/shop/${privateShop.slug}/courses/discover-scuba-diving/edit`);
  await page.getByRole("button", { name: "Hide from the catalog" }).click();
  await expect(page.getByText("Hidden from divers")).toBeVisible();

  // The shop's own owner, at a bare URL, carrying nothing. The refusal is
  // decided above the streaming boundary, so this is a real 404 rather than a
  // 200 with a refusal in the payload — which is the whole point of the
  // status line, and what a `curl` was reading.
  expect((await page.goto(publicUrl))?.status()).toBe(404);

  // The door that works, and the only one: minted on the tap by a route that
  // has just proved this reader is this shop's live staff.
  await page.goto(`/shop/${privateShop.slug}/courses/discover-scuba-diving/edit`);
  await page.getByRole("link", { name: "Preview" }).click();
  await expect(page).toHaveURL(/\/courses\/discover-scuba-diving\?preview=/);
  await expect(
    page.getByRole("heading", { name: "Discover Scuba Diving", level: 1 }),
  ).toBeVisible();

  // And the capability is not an authorisation. A stranger handed that exact
  // link gets past the edge and meets the page's own live per-shop check,
  // which is the one that decides — so they read no course either way.
  const previewed = page.url();
  await page.context().clearCookies();
  await page.goto(previewed);
  await expect(page.getByRole("heading", { name: "Discover Scuba Diving", level: 1 })).toHaveCount(
    0,
  );
  expect((await page.goto(publicUrl))?.status()).toBe(404);
});

/**
 * The mint route is a `/shop/**` surface and carries that namespace's rules:
 * `requireShopSurface` reads the shop off the session and refuses a URL naming
 * any other, so a live staffer of one shop cannot mint a capability for
 * another's draft. That is the scope binding asserted at the door rather than
 * only in the signature (security review, issue #1735).
 */
test("the preview route refuses to mint for a shop the staffer is not in", async ({
  page,
  privateShop,
}) => {
  // `page.request` rather than `page.goto`: it carries this context's session
  // cookies and reads the status without rendering, and the refusals below are
  // body-less 404s that Chromium declines to paint at all.
  const mint = (path: string) => page.request.get(path);

  // Signed in as this private shop's owner, so its own course mints and the hop
  // lands on the public page.
  expect(
    (await mint(`/shop/${privateShop.slug}/courses/discover-scuba-diving/preview`)).status(),
  ).toBe(200);
  // blue-mantis is somebody else's shop, whatever this session is.
  expect((await mint("/shop/blue-mantis/courses/discover-scuba-diving/preview")).status()).toBe(
    404,
  );
  // And a course this shop does not hold is refused here rather than redirected
  // to a URL the edge would refuse one hop later.
  expect(
    (await mint(`/shop/${privateShop.slug}/courses/never-minted-course/preview`)).status(),
  ).toBe(404);
});

test("the course editor exposes private-session pricing alongside standard pricing", async ({
  privateShop,
  page,
}) => {
  test.setTimeout(30_000);
  // Private courses are no longer a separate visibility mode. The editor
  // keeps private-group pricing as an optional second price instead.
  await page.goto(`/shop/${privateShop.slug}/courses/rescue-diver/edit`);
  await expect(page.getByLabel("Private session price")).toBeVisible();
});

/**
 * **Two tabs, and the second one does not silently revert the first.**
 *
 * The editor posts its *whole* page, so a second writer did not overwrite one
 * field — they reverted every section, pricing, photos, the day-by-day plan and
 * the FAQ, to whatever the row held when their tab opened. No warning, and the
 * first writer's work gone with no record it had existed (issue #820). An owner
 * and a manager tidying the catalogue in one afternoon is enough.
 *
 * No test could see it because a test opens one page. This one opens two.
 */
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

    // Both tabs load *before* either saves — the whole premise.
    const second = makeActivitySafe(await context.newPage());
    await second.goto(url);
    await expect(second.locator('[name="summary"]')).toBeVisible();

    await summary.fill("Saved by the first tab");
    await first.getByRole("button", { name: "Save", exact: true }).click();
    await expect(first.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

    // The second tab is holding the page as it was before that save.
    await second.locator('[name="summary"]').fill("Saved by the second tab");
    await second.getByRole("button", { name: "Save", exact: true }).click();

    // Refused, and it says so.
    await expect(
      second.getByRole("alert").filter({ hasText: "Somebody else changed this page" }),
    ).toBeVisible();
    // **And what they typed is still in the box** — the point of refusing rather
    // than redirecting, which would re-render the form from the database.
    await expect(second.locator('[name="summary"]')).toHaveValue("Saved by the second tab");

    // The first tab's work survives.
    await first.reload();
    await expect(first.locator('[name="summary"]')).toHaveValue("Saved by the first tab");
  });
});

/**
 * **Four hops away, and the afternoon is still there.**
 *
 * The editor is one long page with no autosave. Under Cache Components a
 * navigated-away page is *hidden* rather than unmounted, so one hop away and
 * back keeps the form on its own — but React's Activity holds three routes,
 * and past that the draft is evicted with nothing to say so. Which trip
 * crosses that line is invisible from the outside; that is the whole defect
 * (issue #815). The session draft is what covers it, so this walks the
 * distance rather than trusting the unit test's jsdom.
 */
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
    // The first keystroke after a navigation can land before React attaches
    // to the form — a native event the dirty flag never hears, so the bar
    // below never says "Unsaved changes". Wait for the guard to say it is
    // listening, the way the orders and counter searches are waited on.
    await editorHydrated(page).waitFor();
    await summary.fill("Half a thought, never saved");
    // The bar says so, pinned to the bottom edge rather than four thousand
    // pixels down where Save used to be the only sign this was a form — and it
    // names the section, since the rail arrived (ADR
    // 20260827-the-shops-shelves): "Unsaved changes" alone left the writer to
    // find which of eight sections it meant.
    await expect(page.getByText("Unsaved changes in The pitch", { exact: true })).toBeVisible();

    // **Four routes, and four is the point** — React's Activity holds three, so
    // a three-hop walk never reaches the eviction this test exists to cover.
    //
    // The walk goes the way a staffer's would: two of the sidebar's sections,
    // then two places the search finds (ADR 20261001-logbook). Today's
    // accessible name carries its blocked-diver badge, which is why it is
    // matched by prefix.
    const goByBar = async (name: RegExp) => {
      await page
        .getByRole("navigation", { name: "Main", exact: true })
        .getByRole("link", { name })
        .click();
    };
    const goBySearch = async (name: string) => {
      await page.locator("header").getByRole("button", { name: "Search" }).click();
      await page
        .getByRole("combobox", { name: "Search divers, trips, and pages", exact: true })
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

    // Back the way a person would come back: through the search, not history.
    await page.locator("header").getByRole("button", { name: "Search" }).click();
    await page
      .getByRole("combobox", { name: "Search divers, trips, and pages", exact: true })
      .fill("Courses");
    await page
      .getByRole("option", { name: /Courses/ })
      .first()
      .click();
    await page.waitForURL(/\/courses$/);
    // By the door's own accessible name. The row is one `LedgerRow` whose
    // stretched link is labelled "Edit {title}", and the Schedule act beside it
    // is "Schedule a session of {title}" — so a bare substring match on the
    // course title finds both and takes whichever comes first in the DOM, which
    // since slice 9g is the one that leaves for the board.
    await page.getByRole("link", { name: "Edit Discover Scuba Diving", exact: true }).click();
    await page.waitForURL(/\/edit/);

    await expect(page.locator('[name="summary"]')).toHaveValue("Half a thought, never saved");
    await expect(page.getByText("put back", { exact: false })).toBeVisible();
  });
});

/**
 * The FAQ used to be one textarea holding a format — blank lines between
 * pairs, first line the question — and a shop that forgot the blank line
 * published one enormous question. Two boxes per pair now, and the save
 * round-trips them.
 */
test("writes a FAQ pair through two boxes and shows it to a diver", async ({
  privateShop,
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto(`/shop/${privateShop.slug}/courses/rescue-diver/edit`);
  await openCourseSection(page, "faq");
  await page.getByRole("button", { name: "Add a question" }).click();
  await page
    .getByLabel(/^Question \d+$/)
    .last()
    .fill("Do I need my own gear?");

  // Half a pair is refused, and says which half: the browser stops the save and points at the
  // unanswered box (the answer is required once its question has words).
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByLabel("Answer").last()).toHaveJSProperty("validity.valueMissing", true);
  await expect(page.getByLabel(/^Question \d+$/).last()).toHaveValue("Do I need my own gear?");

  await page.getByLabel("Answer").last().fill("No — every rental is part of the fee.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Course page saved");

  await page.goto(`/s/${privateShop.slug}/courses/rescue-diver`);
  // The answer is behind its own disclosure, the way a diver meets it.
  await page.getByText("Do I need my own gear?").click();
  await expect(page.getByText("No — every rental is part of the fee.")).toBeVisible();
});

/**
 * **Learning materials, from the editor to the student** (ADR
 * 20261008-course-learning-materials). A shop names one, is refused an http
 * link, saves an https one; a diver who books the course reads it on their
 * thread; the instructor ticks it done on the session's roster, and the
 * thread says so.
 *
 * `privateShop`, because it writes the course's own content.
 */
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
  await page.getByRole("button", { name: "Add a material" }).click();
  await page
    .getByLabel(/^Material \d+$/)
    .last()
    .fill("Pool skills video");
  await page.getByLabel("Link").last().fill("http://example.com/pool");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Each link has to start with https://.")).toBeVisible();

  await page.getByLabel("Link").last().fill("https://example.com/pool");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Course page saved");

  // A diver, on their own browser profile, books the seeded three-day session.
  const diverContext = await browser.newContext({ baseURL: workerBaseURL });
  const diverPage = makeActivitySafe(await diverContext.newPage());
  await diverPage.goto(`/s/${slug}/courses/open-water-diver`);
  await diverPage.getByRole("link", { name: "Enroll on this date" }).first().click();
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

  await expect(diverPage.getByRole("heading", { name: "Before your first day" })).toBeVisible();
  const material = diverPage.getByRole("link", { name: "Pool skills video" });
  await expect(material).toHaveAttribute("href", "https://example.com/pool");
  // The thread's URL is a bearer capability: a link out never carries it.
  await expect(material).toHaveAttribute("rel", /noreferrer/);
  await expect(diverPage.getByText("The shop has these marked done")).toHaveCount(0);

  // The instructor ticks it on the session's own roster.
  const trip = await findTripOnBoard(page, slug, /Open Water Diver — three-day course/);
  await trip.click();
  await openTripTab(page, "Trip");
  const row = await rosterRow(page, diver);
  await openRosterDetails(row);
  await expect(row.getByRole("button", { name: "Mark materials done", exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Mark materials done" }).click();
  await expect(page.getByText("Learning materials updated")).toBeVisible();
  await expect(row.getByRole("button", { name: "Mark materials done", exact: true })).toHaveCount(
    0,
  );
  await expect(row.getByText(/^Materials done ·/)).toBeVisible();

  await diverPage.reload();
  await expect(diverPage.getByText("The shop has these marked done")).toBeVisible();
  await expect(diverPage.getByRole("link", { name: "Pool skills video" })).toBeVisible();
  await diverContext.close();
});

/**
 * **A course whose fee includes the gear** (fifth-loop ideas, item 16). The
 * shop ticks the course's switch; a student who books a session is asked for
 * sizes with no rental price, and the bag list says the shop brings the set.
 *
 * `privateShop`, because it writes the course's own row.
 */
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
  await page.getByRole("checkbox", { name: "Gear is part of the course fee" }).check();
  // Exercise a deliberately partial kit, independently of the demo full-kit default.
  const includedKinds = page.getByTestId("course-included-kinds");
  await expect(includedKinds.getByRole("checkbox")).not.toHaveCount(0);
  for (const checkbox of await includedKinds.getByRole("checkbox").all()) {
    await checkbox.uncheck();
  }
  for (const kind of ["bcd", "regulator", "weights"]) {
    await includedKinds.locator(`input[value="${kind}"]`).check();
  }
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Course page saved");
  await page.reload();
  await expect(
    page.getByRole("checkbox", { name: "Gear is part of the course fee" }),
  ).toBeChecked();

  const diverContext = await browser.newContext({ baseURL: workerBaseURL });
  const diverPage = makeActivitySafe(await diverContext.newPage());
  await diverPage.goto(`/s/${slug}/courses/open-water-diver`);
  await diverPage.getByRole("link", { name: "Enroll on this date" }).first().click();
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
  // Personal gear is the student's own: not offered here, listed to bring.
  await expect(gear.getByRole("checkbox", { name: /^Mask/ })).toHaveCount(0);
  await expect(diverPage.getByText(/^Scuba unit \(BCD, regulator, tank, weights\)$/)).toBeVisible();
  await expect(diverPage.getByText("Snorkel", { exact: true })).toBeVisible();
  await diverContext.close();
});

/**
 * **The agency-wording door is for the staffer who can walk through it** (UX
 * review 2026-10-10, item 16). The course editor draws its Forms section only
 * for someone who may configure courses, so a divemaster reading the roster is
 * told the wording is missing and is offered no link into an editor with no
 * Forms in it. The demo's forms carry the shop's words (fourth review, item
 * 53), so each test first adds one the shop has named and not yet written.
 */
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
