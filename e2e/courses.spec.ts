import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { openIfClosed } from "./dom-helpers";
import { expect, READ_ONLY, test } from "./fixtures";
import { acceptAgeAttestation, openThreadStep } from "./helpers";
import { seedFacts } from "./shop-facts";

const diverCopy = diverTranslator("en-US");

const contactRequiredCopy = diverTranslator("en-US")("inquiry.errors.contactRequired");

/**
 * **"More details" on the date-request composer** (2026-09-17). An alternative
 * date, where the diver is up to and anything else sit behind one disclosure —
 * closed at rest, and still inside the form, because a `<details>` hides its
 * content without taking it out of the submission.
 *
 * `page.locator("summary")` rather than a role query: Playwright gives
 * `<summary>` no implicit role.
 */
const openMoreDetails = (page: Page) =>
  page
    .locator("summary")
    .filter({ hasText: diverCopy("inquiry.moreDetails") })
    .click();

test("an uncertified visitor can enroll in an instructor-staffed Discover Scuba session and save rental preferences", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis");
  await page.getByRole("link", { name: /Discover Scuba — Pool & Reef/ }).click();
  // Wait for the navigation before asserting on text. `click()` returns as soon
  // as the click is dispatched, so the next assertion can still run against the
  // schedule — where "Course session · Discover Scuba Diving" appears once per
  // seeded session. A strict-mode violation is thrown immediately rather than
  // retried, so that race fails the test outright instead of settling.
  await expect(page).toHaveURL(/\/s\/blue-mantis\/trips\/[0-9a-f-]{36}/);
  await expect(page.getByText("Course session · Discover Scuba Diving")).toBeVisible();
  // The course timeline and its included gear remain visible before enrollment.
  const coursePlan = page.getByTestId("trip-course-plan");
  await expect(coursePlan.getByText("Your afternoon")).toBeVisible();
  const copy = diverTranslator("en-US");
  const facts = page.getByRole("region", { name: copy("trip.goodToKnow") });
  for (const key of [
    "trip.providedItems.scubaUnit",
    "trip.rentalItems.mask",
    "trip.rentalItems.wetsuit",
    "trip.rentalItems.fins",
    "trip.rentalItems.diveComputer",
    "trip.personalGear.snorkel",
    "trip.personalGear.boots",
  ] as const) {
    await expect(facts.getByText(copy(key), { exact: true })).toBeVisible();
  }
  await expect(page.getByText("One dive · site to be confirmed", { exact: true })).toBeVisible();
  // The course session line links out to the course page (a crawlable
  // inbound link for SEO), mirroring the link the schedule list already
  // carries — never just a bare name.
  // `exact` because the page now also carries "Also on the schedule", whose
  // ledger rows are overlay links labelled with the departure's own title —
  // and "Discover Scuba Diving — afternoon" contains this name. Two different
  // links, one a course and one a departure; this assertion is about the
  // course, so it names it exactly rather than by prefix.
  const courseLink = page.getByRole("link", { name: "Discover Scuba Diving", exact: true });
  await expect(courseLink).toHaveAttribute("href", /\/courses\//);
  await expect(courseLink).toHaveAttribute("href", "/s/blue-mantis/courses/discover-scuba-diving");
  await expect(page.getByRole("link", { name: diverCopy("trip.addToCalendar") })).toBeVisible();
  await expect(page.getByRole("button", { name: diverCopy("trip.shareWithBuddy") })).toBeVisible();
  const calendar = await page.request.get(`${new URL(page.url()).pathname}/calendar`);
  expect(calendar.ok()).toBe(true);
  expect(calendar.headers()["content-type"]).toContain("text/calendar");
  expect(await calendar.text()).toContain("BEGIN:VCALENDAR");

  // The booking form is controlled, so wait for hydration before typing.
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByRole("textbox", { name: "Name" }).fill("Nora Quinn");
  await page.getByRole("textbox", { name: "Email" }).fill("nora@example.com");
  await acceptAgeAttestation(page);
  await page
    .getByRole("button", { name: /^(Book (this seat|\d+ seats|the last seat)|Enroll)$/ })
    .click();
  await expect(page.getByRole("heading", { name: /You’ve got a seat, Nora/ })).toBeVisible();
  // The session's own afternoon rides along on her thread (issue #2795).
  await expect(page.getByRole("region", { name: "Your afternoon" })).toBeVisible();
  await expect(
    page.getByText("Marcus · Instructor", { exact: true }).filter({ visible: true }),
  ).toBeVisible();

  // Sizes live in the thread's "Gear and sizes" step, and at most one step is
  // open at rest (ADR 20260827-the-divers-thread, decision 3).
  await openThreadStep(page, "gear");
  await expect(page.getByText(/^Estimated rental:/).filter({ visible: true })).toHaveCount(0);
  await page.getByLabel("BCD size").selectOption("L");
  await page.getByLabel("Wetsuit size").selectOption("XL");
  await page.getByRole("button", { name: diverCopy("rental.saveFit") }).click();
  // The page-level notice the redirect carries, for the reason `nitrox.spec.ts`
  // gives: the form's own "Saved." is inside the gear step, which comes back shut.
  await expect(page.getByText("the crew will have your sizes")).toBeVisible();
});

/**
 * **A course whose fee includes the gear rents nothing at booking** (issue
 * #2795). With cards taken and gear priced online, an ordinary departure's
 * booking form asks "Need rental gear?" and prices each piece; the seed's
 * Discover Scuba session, whose course includes its gear, asks nothing and
 * prices nothing, so the card is charged the course fee alone. A shop of its
 * own: connecting Stripe is shop configuration.
 */
test("a gear-included course session quotes no rental at booking", async ({
  page,
  request,
  privateShop,
}) => {
  const diver = diverTranslator("en-US");
  const SHOP = privateShop.slug;
  await seedFacts(request, ["stripeAccount"], { slug: SHOP });
  await page.context().clearCookies();

  await page.goto(`/s/${SHOP}`);
  await page
    .getByRole("link", { name: /Night Dive — City of Washington/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/trips\/[0-9a-f-]{36}/);
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await expect(page.getByLabel(diver("bookingGear.needGear"))).toBeVisible();

  await page.goto(`/s/${SHOP}`);
  await page
    .getByRole("link", { name: /Discover Scuba — Pool & Reef/ })
    .first()
    .click();
  await expect(page.getByText("Course session · Discover Scuba Diving")).toBeVisible();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  // Pay at booking is on here too: the button says so.
  await expect(page.getByRole("button", { name: /^(Book and pay|Enroll and pay)/ })).toBeVisible();
  await expect(page.getByLabel(diver("bookingGear.needGear"))).toHaveCount(0);
  await expect(page.locator("#book").getByText(/Gear for this diver/)).toHaveCount(0);
});

test("the beginner doors precede agency choices and link to the shop catalog", async ({ page }) => {
  const diver = diverTranslator("en-US");
  await page.goto("/s/blue-mantis/courses?agency=ssi");
  const doors = page.getByRole("list", { name: diver("courses.index.doorsLabel") });
  await expect(
    doors.getByRole("link", { name: diver("courses.index.doors.try"), exact: true }),
  ).toHaveAttribute("href", "/s/blue-mantis/courses/discover-scuba-diving");
  await expect(
    doors.getByRole("link", { name: diver("courses.index.doors.certify"), exact: true }),
  ).toHaveAttribute("href", "/s/blue-mantis/courses/open-water-diver");
  await expect(
    doors.getByRole("link", { name: diver("courses.index.doors.refresh"), exact: true }),
  ).toHaveAttribute("href", "/s/blue-mantis/courses/scuba-refresher");
  const tabs = page.getByRole("navigation", { name: diver("courses.index.agencyTabsLabel") });
  const doorBox = await doors.boundingBox();
  const tabBox = await tabs.boundingBox();
  if (!doorBox || !tabBox) throw new Error("course choices are missing");
  expect(doorBox.y).toBeLessThan(tabBox.y);
  await doors.getByRole("link", { name: diver("courses.index.doors.try"), exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Discover Scuba Diving" }),
  ).toBeVisible();
});

// Issue #4329: the waiver's medical questions are a link away before booking,
// read-only, with nothing to answer and a way back to the course.
test("a visitor reads a course's medical questions before booking", async ({ page }) => {
  const diver = diverTranslator("en-US");
  await page.goto("/s/blue-mantis/courses/discover-scuba-diving");
  await page.getByRole("link", { name: diver("course.medicalQuestionsLink") }).click();
  await expect(page).toHaveURL("/s/blue-mantis/courses/discover-scuba-diving/medical-questions");
  await expect(
    page.getByRole("heading", { name: diver("course.medicalQuestions.title") }),
  ).toBeVisible();
  await expect(page.getByText("I am over 45 years of age.")).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await page
    .getByRole("link", { name: /Discover Scuba Diving/ })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Discover Scuba Diving" }),
  ).toBeVisible();
});

test("a signed-out visitor browses the public course catalog, with the editor still gated", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis/courses");
  await expect(
    page.getByRole("heading", { level: 1, name: diverCopy("courses.index.title") }),
  ).toBeVisible();
  // Rows are h3 under the prerequisite group's own h2 ("Start here",
  // "Requires Open Water or higher") — the ladder grouping from the
  // 2026-08-28 diver-views review, finding 13.
  await expect(
    page.getByRole("heading", { level: 2, name: diverCopy("courses.index.groupStart") }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 3, name: "Open Water Diver", exact: true }),
  ).toBeVisible();
  // When each course next runs, as the storefront's shelf says it (fourth
  // review, item 33), and a door to ask on a course with nothing on the board.
  const openWater = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Open Water Diver", exact: true }) });
  await expect(openWater).toContainText(/\w{3},\s\w{3}\s\d{1,2}/);
  await expect(openWater.getByRole("link", { name: /seats? left/ }).first()).toHaveAttribute(
    "href",
    /^\/s\/blue-mantis\/trips\//,
  );
  const ask = page
    .getByRole("link")
    .filter({ hasText: diverCopy("courses.index.askForADate") })
    .first();
  await expect(ask).toHaveAttribute("href", /^\/s\/blue-mantis\/courses\/[^#]+#get-in-touch$/);
  // No staff affordance renders at all — not disabled, absent (AGENTS.md
  // hard rule: gate by not rendering).
  await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Hide|^Show/ })).toHaveCount(0);

  // Certification paths are gone entirely (ADR
  // 20260805-remove-certification-paths) — no link out to them from the
  // catalog, and nothing left at the URL they used to hold. `paths` falls
  // through to the course-slug route, where no such course exists, so the
  // status is the proxy's refusal above the streaming boundary (ADR
  // 20260912-the-public-namespace-refuses-at-the-edge). Asserted as a status
  // as well as a heading: while this only read the heading, the retired URL
  // answered 200 and stayed indexable, which is the whole of what "gone
  // entirely" was supposed to mean.
  await expect(page.getByRole("link", { name: /certification paths/i })).toHaveCount(0);
  expect((await page.request.get("/s/blue-mantis/courses/paths")).status()).toBe(404);
  await page.goto("/s/blue-mantis/courses/paths");
  // Inside a shop's namespace the refusal is the shop's own, framed by its
  // chrome and pointing back at its schedule (issue #765).
  await expect(
    page.getByRole("heading", { name: diverCopy("notFound.shop.heading") }),
  ).toBeVisible();
});

/**
 * The agency toggle a diver gets, the same control the staff roster wears.
 * A shop teaches to one agency's standards at a time and the catalog reads in
 * progression order, which only means anything inside one agency's ladder — so
 * the diver-facing list is one ladder with a way to switch, never both
 * interleaved.
 */
test("a diver reads one agency's ladder at a time and can switch between them", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis/courses");
  const tabs = page.getByRole("navigation", { name: diverCopy("courses.index.agencyTabsLabel") });
  await expect(tabs.getByRole("link", { name: "PADI" })).toHaveAttribute("aria-current", "true");

  // The shop's first agency keeps the bare URL canonical, so what a diver
  // lands on and what a search engine indexes are the same page.
  const list = page.getByRole("listitem");
  await expect(list.filter({ hasText: "Open Water Diver" }).first()).toBeVisible();
  await expect(list.filter({ hasText: "SSI Open Water Diver" })).toHaveCount(0);

  await tabs.getByRole("link", { name: "SSI" }).click();
  await expect(page).toHaveURL("/s/blue-mantis/courses?agency=ssi");
  await expect(list.filter({ hasText: "SSI Open Water Diver" })).toHaveCount(1);
  await expect(tabs.getByRole("link", { name: "SSI" })).toHaveAttribute("aria-current", "true");

  // The per-row agency pill is gone with the arrival of the tabs — the same
  // trade the staff roster made: a badge on every row repeating one of two
  // answers, replaced by the control that acts on it.
  await expect(list.first().getByText("SSI", { exact: true })).toHaveCount(0);
});

test("a diver with no workable date reaches the shop, and is offered flexible timing", async ({
  page,
}) => {
  // Signed out: this is the composer a prospective diver meets, not staff.
  await page.goto("/s/blue-mantis/courses/open-water-diver");

  const inquiry = page.locator("#get-in-touch");
  await expect(inquiry.locator("> summary")).toHaveText(
    diverTranslator("en-US")("course.askAnotherDate"),
  );
  await openIfClosed(inquiry);
  await inquiry.scrollIntoViewIfNeeded();
  await page.getByLabel(diverCopy("inquiry.yourName")).fill("Mira Delgado");
  await page.getByLabel(diverCopy("inquiry.yourEmail")).fill("mira.delgado.e2e@example.com");
  await page.getByLabel(diverCopy("inquiry.howManyDivers")).fill("3");
  // The flexible option accepts an exact or loose answer; the date field
  // beside it is a first choice, never a hold.
  await page.getByLabel(diverCopy("inquiry.whenSuits")).fill("the week of 12 August");
  // "Your diving experience", the alternative date and "Anything else" moved
  // behind one "More details" disclosure on 2026-09-17 — three answers a diver
  // almost never has, against a composer that met them with ten boxes. Closed,
  // they still submit; a spec that fills one opens it first.
  await openMoreDetails(page);
  // The option's value is now the code ("never"), not its rendered label —
  // src/lib/training/course-inquiry.ts returns codes, and the diver bundle supplies
  // the sentence.
  await page.getByLabel(diverCopy("inquiry.whereYouAreUpTo")).selectOption("never");
  await page
    .getByLabel(diverCopy("inquiry.anythingElse"))
    .fill("We are ashore only on the Tuesday.");

  // Send is the whole choice. "Open in your email app" and "Copy message"
  // stood beside it and both handed the diver a draft to send themselves —
  // no row recorded, no shop notified, and a silent dead end on a phone with
  // no mail client configured, which is the very case they were meant to
  // cover. What replaces them is what was always underneath: the shop's own
  // address and number, as live links.
  await expect(inquiry.getByRole("region", { name: "Your message so far" })).toHaveCount(0);
  await expect(inquiry.getByRole("link", { name: "Open in your email app" })).toHaveCount(0);
  await expect(inquiry.getByRole("button", { name: "Copy message" })).toHaveCount(0);

  await inquiry.getByRole("button", { name: diverCopy("inquiry.send"), exact: true }).click();
  await expect(inquiry.getByText(diverCopy("inquiry.sentHeading"), { exact: true })).toBeVisible();
  await expect(inquiry.getByRole("link", { name: "front.desk@mail.example" })).toBeVisible();
});

test("a blank inquiry is rejected, not defaulted — a way to reply is required", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis/courses/open-water-diver");
  const inquiry = page.locator("#get-in-touch");
  await expect(inquiry.locator("> summary")).toHaveText(
    diverTranslator("en-US")("course.askAnotherDate"),
  );
  await openIfClosed(inquiry);
  await inquiry.scrollIntoViewIfNeeded();

  // Nothing filled in: both refusals land at once rather than one after the
  // other, so a diver fixes the form in one pass instead of two.
  await inquiry.getByRole("button", { name: diverCopy("inquiry.send"), exact: true }).click();
  await expect(inquiry.getByText(contactRequiredCopy)).toBeVisible();
  await expect(inquiry.getByText(diverCopy("inquiry.sentHeading"), { exact: true })).toHaveCount(0);

  // Experience is useful context, but a request with no address and no number is
  // still a question nobody can answer.
  await openMoreDetails(page);
  await page.getByLabel(diverCopy("inquiry.whereYouAreUpTo")).selectOption("never");
  await inquiry.getByRole("button", { name: diverCopy("inquiry.send"), exact: true }).click();
  await expect(inquiry.getByText(contactRequiredCopy)).toBeVisible();
  await expect(inquiry.getByText(diverCopy("inquiry.sentHeading"), { exact: true })).toHaveCount(0);

  // A phone number on its own clears it: either one, never both.
  await page.getByLabel(diverCopy("inquiry.yourPhone")).fill("+1 305 555 0177");
  await inquiry.getByRole("button", { name: diverCopy("inquiry.send"), exact: true }).click();
  await expect(inquiry.getByText(diverCopy("inquiry.sentHeading"), { exact: true })).toBeVisible();
});

test("a diver's inquiry is recorded server-side and the shop's details stay reachable after sending", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis/courses/open-water-diver");
  const inquiry = page.locator("#get-in-touch");
  await expect(inquiry.locator("> summary")).toHaveText(
    diverTranslator("en-US")("course.askAnotherDate"),
  );
  await openIfClosed(inquiry);
  await inquiry.scrollIntoViewIfNeeded();
  await page.getByLabel(diverCopy("inquiry.yourName")).fill("Sena Okafor");
  await page.getByLabel(diverCopy("inquiry.yourEmail")).fill("sena.okafor.e2e@example.com");
  await page.getByLabel(diverCopy("inquiry.yourPhone")).fill("+1 305 555 0199");
  // One diver is already in the box — nobody fills in a field to say the
  // obvious.
  await expect(page.getByLabel(diverCopy("inquiry.howManyDivers"))).toHaveValue("1");
  await page.getByLabel(diverCopy("inquiry.whenSuits")).fill("any weekend this autumn");
  await openMoreDetails(page);
  await page.getByLabel(diverCopy("inquiry.whereYouAreUpTo")).selectOption("certified");

  await inquiry.getByRole("button", { name: diverCopy("inquiry.send"), exact: true }).click();

  // The composer collapses into a confirmation — task 7's server-recorded
  // send, not just the mailto fallback — and still leaves the shop's own
  // contact details on screen underneath it.
  await expect(inquiry.getByText(diverCopy("inquiry.sentHeading"), { exact: true })).toBeVisible();
  await expect(inquiry.getByText("front.desk@mail.example")).toBeVisible();
});

/**
 * The public pages' spine. Before this the catalog was structurally
 * unreachable: `publicCoursesPath` was linked only from inside the courses
 * subtree, so a diver who landed on the schedule had no way to discover that
 * the shop teaches anything at all. The header carries the map on every public
 * page, so the walk works from wherever a diver came in.
 */
/**
 * The storefront's courses shelf and the display-scale h1 both land with slice
 * 6i of ADR 20260827-clearwater-surface-language, decision 8: courses follow
 * the week as a shelf, and the public h1 resolves the `text-2xl`/`text-[2.5rem]`
 * disagreement upward.
 */
test.describe("courses on the shopfront", () => {
  test("Open Water distinguishes the untimed swim from the ten-minute float", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/s/blue-mantis/courses/open-water-diver");
    const swimmingFaq = page.locator("#faqs details").filter({ hasText: "strong swimmer" });
    await openIfClosed(swimmingFaq);
    for (const section of [page.locator("#about"), page.locator("#how-it-runs"), swimmingFaq]) {
      await expect(section).toContainText(/swim[^.!]*no time limit/i);
      await expect(section).toContainText("10-minute float");
      await expect(section).not.toContainText(/neither.*timed|assessment \(not timed\)/i);
    }
  });

  test("the shelf shows three rungs and a door to the rest", { tag: READ_ONLY }, async ({
    page,
  }) => {
    await page.goto("/s/blue-mantis");
    const shelf = page.getByRole("region", { name: diverCopy("courses.index.title") });
    await expect(shelf).toBeVisible();
    // Three, and no more: a shelf that grew to the whole catalog would be a
    // second page glued under the first.
    // Session dates have their own nested list; the shelf still owns exactly
    // three course cards, not a second catalog.
    const cards = shelf.locator(":scope > ul > li");
    await expect(cards).toHaveCount(3);
    await expect(
      shelf.getByRole("link", { name: diverCopy("courses.shelf.allCourses") }),
    ).toHaveAttribute("href", "/s/blue-mantis/courses");
    const courseDoor = cards.first().locator(":scope > a");
    await expect(courseDoor).toHaveAttribute("href", /^\/s\/blue-mantis\/courses\/[a-z0-9-]+$/);
    await courseDoor.click();
    await expect(page).toHaveURL(/\/s\/blue-mantis\/courses\/[a-z0-9-]+$/);
  });

  test("both public course routes render their h1 at the display scale", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/s/blue-mantis/courses");
    await expect(
      page.getByRole("heading", { level: 1, name: diverCopy("courses.index.title") }),
    ).toHaveClass(/text-\[min\(2\.5rem,12vw\)\]/);

    await page.goto("/s/blue-mantis/courses/open-water-diver");
    await expect(page.getByRole("heading", { level: 1 })).toHaveClass(
      /text-\[min\(2\.5rem,12vw\)\]/,
    );
  });
});

test.describe("the public header nav", () => {
  test("walks a diver from the schedule to the catalog and back", async ({ page }) => {
    await page.goto("/s/blue-mantis");
    const nav = page.getByRole("navigation", { name: diverCopy("shopChrome.navAriaLabel") });
    await expect(nav.getByRole("link", { name: "Schedule" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await nav.getByRole("link", { name: diverCopy("courses.index.title") }).click();
    await expect(page).toHaveURL("/s/blue-mantis/courses");
    await expect(
      page.getByRole("heading", { level: 1, name: diverCopy("courses.index.title") }),
    ).toBeVisible();
    // The tab a diver is standing on says so, and only that one.
    await expect(nav.getByRole("link", { name: diverCopy("courses.index.title") })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(nav.getByRole("link", { name: "Schedule" })).not.toHaveAttribute("aria-current");

    await nav.getByRole("link", { name: "Schedule" }).click();
    await expect(page).toHaveURL("/s/blue-mantis");
  });

  test("reaches the catalog from a departure's booking page too", async ({ page }) => {
    // A diver who followed a shared trip link is the one most likely to be
    // wondering how to get certified in the first place.
    await page.goto("/s/blue-mantis");
    await page
      .locator("li")
      .filter({ hasText: "Two-Tank Reef — Molasses & French" })
      .getByRole("link", { name: "Two-Tank Reef — Molasses & French" })
      .click();
    await expect(page).toHaveURL(/\/s\/blue-mantis\/trips\/[0-9a-f-]{36}/);

    const nav = page.getByRole("navigation", { name: diverCopy("shopChrome.navAriaLabel") });
    // A departure has no closer parent than the schedule it was found on.
    await expect(nav.getByRole("link", { name: "Schedule" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await nav.getByRole("link", { name: diverCopy("courses.index.title") }).click();
    await expect(page).toHaveURL("/s/blue-mantis/courses");
  });

  test("keeps the shop's phone and email in the footer, once", async ({ page }) => {
    await page.goto("/s/blue-mantis");
    const header = page.getByRole("banner");
    const footer = page.getByRole("contentinfo");
    await expect(footer.locator('a[href^="tel:"]')).toBeVisible();
    await expect(footer.locator('a[href^="mailto:"]')).toBeVisible();
    // The header used to repeat both on every page; it is the shop's name and
    // where you can go, nothing else.
    await expect(header.locator('a[href^="tel:"]')).toHaveCount(0);
    await expect(header.locator('a[href^="mailto:"]')).toHaveCount(0);
  });
});
