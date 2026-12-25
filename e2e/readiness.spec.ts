import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openIfClosed } from "./dom-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow, openThreadStep, threadStatus } from "./helpers";
import { seedFacts } from "./shop-facts";
import { createTrip, findTripOnBoard, openTripAbout } from "./trip-page-helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const fitKeptByCrewKeikoBCDMCopy = diverTranslator("en-US")("ready.fitKeptByCrew", {
  name: "Keiko Tanaka",
  item: "BCD",
  size: "M",
});

test.describe("staff-prepared trip", () => {
  signedInAsOwner();

  /**
   * The balance row names its amount, and the lodging row says why it asks: the
   * receipt panel only exists once something has already settled.
   */
  test("the spine names the fare it is asking for, and says what the hotel is for", async ({
    page,
  }) => {
    // Two multi-navigation journeys plus a sign-out.
    test.setTimeout(60_000);
    const title = `Fare Named Run ${e2eNow().getTime()}`;

    await createTrip(page, {
      title,
      date: daysFromNow(4),
      departsAt: "08:00",
      returnsAt: "11:00",
      capacity: 6,
      price: 145,
    });
    // The seeded default gate does not ask for payment, so this trip sets it.
    await (await findTripOnBoard(page, "blue-mantis", title)).click();
    await openTripAbout(page);
    const requirements = page.locator("details#requirements");
    await openIfClosed(requirements);
    await requirements.getByLabel(staff("trips.requirements.requirePayment")).check();
    await requirements.getByRole("button", { name: staff("trips.requirements.save") }).click();
    // Wait for the save's redirect: dropping the session mid-flight lands it on /sign-in.
    await expect(page.getByRole("status")).toContainText("requirements updated");
    // The visitor below is anyone without the staff cookie (see
    // `bookStaffPreparedTrip`).
    await page.context().clearCookies();

    await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
    await page
      .getByRole("list", { name: diver("schedule.tripListLabel") })
      .locator("li")
      .filter({ hasText: title })
      .getByRole("link")
      .click();
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel("Name", { exact: true }).fill("Wren Halloway");
    await page.getByLabel("Email", { exact: true }).fill(`fare-${e2eNow().getTime()}@example.com`);
    await page.getByRole("button", { name: /^Book/ }).click();
    await expect(page).toHaveURL(/\/ready\//);

    // The fare, in the shop's own currency, on the step that is asking for it
    // — and on its summary line, so a diver reads it without opening anything.
    await expect(page.getByText("$145.00 to settle.")).toBeVisible();

    // Both ride inside Day-of details, which gates on neither (ADR 20260827-the-divers-thread).
    await openThreadStep(page, "dayof");
    await expect(
      page.getByRole("heading", { name: diver("ready.hotelPickupLabel") }),
    ).toBeVisible();
    await expect(page.getByLabel(diver("ready.hotelPickupFieldLabel"))).toBeVisible();
  });

  /** Shared by two tests that together did not fit the 15s budget on a loaded machine. */
  async function bookStaffPreparedTrip(page: Page): Promise<string> {
    // The e2eNow() suffix keeps test-side timestamps anchored to the frozen clock.
    const title = `Readiness Run ${e2eNow().getTime()}`;

    await createTrip(page, {
      title,
      date: daysFromNow(4),
      departsAt: "08:00",
      returnsAt: "11:00",
      capacity: 6,
    });
    // Dropping the cookie rather than signing out keeps the server session alive,
    // so the worker's cached staff sign-in serves the next test.
    await page.context().clearCookies();

    await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
    // Scoped to the trip list: other lists on the page never carry a trip's title.
    await page
      .getByRole("list", { name: diver("schedule.tripListLabel") })
      .locator("li")
      .filter({ hasText: title })
      .getByRole("link")
      .click();
    // The booking form is controlled, so wait for hydration before typing.
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel("Name", { exact: true }).fill("Nemo Quinn");
    await page.getByLabel("Email", { exact: true }).fill(`nemo-${e2eNow().getTime()}@example.com`);
    await page.getByRole("button", { name: /^Book/ }).click();
    await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).toBeVisible();

    await expect(page).toHaveURL(/\/ready\//);
    return title;
  }

  // story: READY-01
  test("a booked diver's readiness page lets them act and answers its questions", async ({
    page,
  }) => {
    await bookStaffPreparedTrip(page);
    // The status is said once (ADR 20260827-the-divers-thread, decision 3).
    await expect(threadStatus(page)).toHaveCount(1);
    await expect(threadStatus(page)).toContainText("Next:");
    await expect(page.getByText(diver("thread.stepGear"))).toBeVisible();
    // At most one step is open at rest: the waiver's, as the first thing on this diver.
    await expect(page.locator("[data-thread-step] details[open]")).toHaveCount(1);
    await expect(page.getByRole("button", { name: diver("ready.signWaiver") })).toBeVisible();
    // The emergency contact is asked only by the waiver: asking twice is how a
    // diver ends up correcting the copy the crew is not reading.
    await expect(page.getByRole("heading", { name: "Emergency contact" })).toHaveCount(0);

    // Written to the note column alone, so it cannot blank the sizes beside it;
    // one Save keeps the pickup answered beside it too.
    await openThreadStep(page, "dayof");
    await page.getByLabel(diver("rental.anythingElse")).fill("Titanium hip, I run heavy.");
    await page.getByLabel(diver("ready.hotelPickupFieldLabel")).fill("Ocean Pointe, room 12");
    await page.getByRole("button", { name: diver("ready.dayOfSave") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Saved. The crew will see your answers" }),
    ).toBeVisible();
    // Re-opened first: the save redirects, and the fresh render opens whichever
    // step is first on the diver.
    await openThreadStep(page, "dayof");
    await expect(page.getByLabel(diver("rental.anythingElse"))).toHaveValue(
      "Titanium hip, I run heavy.",
    );
    await expect(page.getByLabel(diver("ready.hotelPickupFieldLabel"))).toHaveValue(
      "Ocean Pointe, room 12",
    );

    // One card says the address, phone, email and map link.
    const arrivalCard = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: diver("trip.arrivalHeading") }) });
    await expect(
      arrivalCard.getByText(diver("notifications.whatsappTemplate.exampleShopName")),
    ).toBeVisible();
    await expect(arrivalCard.getByText("100 Ocean Drive")).toBeVisible();
    await expect(arrivalCard.getByText("Key Largo, FL 33037")).toBeVisible();
    await expect(
      arrivalCard.getByRole("link", { name: "front.desk@mail.example" }),
    ).toHaveAttribute("href", "mailto:front.desk@mail.example");
    // The e2e context refuses the map host probe (fixtures.ts), so no map frame.
    // Its `src` is pinned in TripArrivalCard.test.tsx.
    await expect(page.getByRole("heading", { name: "Your dive shop" })).toHaveCount(0);
    await expect(page.locator("iframe[title^='Map of']")).toHaveCount(0);

    // ADR 20260821-currency-is-what-catches-people: it gates nothing, so prove the
    // answer round-trips and the row settles.
    await openThreadStep(page, "dayof");
    await page
      .getByLabel(diver("ready.lastDivedHeading"))
      .selectOption({ label: diver("ready.diveRecency.over_five_years") });
    await page.getByRole("button", { name: diver("ready.dayOfSave") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Saved. The crew will see your answers" }),
    ).toBeVisible();
    // The settled line reads without opening anything, and the figure moved.
    await expect(page.getByText(diver("ready.diveRecency.over_five_years"))).toBeVisible();
  });

  // story: BOOK-05
  test("a booked diver releases their own seat, and the dead link still names the shop", async ({
    page,
  }) => {
    const title = await bookStaffPreparedTrip(page);
    // Cancelling revokes this very token, so the confirmation is served through
    // the relaxed-revocation branch a unit test cannot reach.
    await page.getByRole("button", { name: diver("ready.cancelSpot") }).click();
    await page.getByRole("button", { name: diver("ready.cancelConfirmButton") }).click();
    await expect(
      page.getByRole("heading", { name: diver("ready.cancelledHeading") }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: diver("ready.cancelledSeeSchedule") }),
    ).toHaveAttribute("href", /^\/s\/[^/]+$/);

    // `/ready` reopened later without `?cancelled=1` (as from the reminder email)
    // still names the shop.
    const readyUrl = new URL(page.url());
    readyUrl.search = "";
    await page.goto(readyUrl.toString());
    await expect(page.getByRole("heading", { name: /This link no longer works/ })).toBeVisible();
    await expect(page.getByText(/Blue Mantis Divers/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Contact Blue Mantis Divers" })).toHaveAttribute(
      "href",
      "mailto:front.desk@mail.example",
    );

    // A cancelled seat must not be mailed a working link back into it, so the
    // rescue refuses; the successful send is in readiness-link-rescue.test.ts.
    await page.getByRole("button", { name: diver("ready.emailFreshLink") }).click();
    await expect(page.getByText(/can.t send a new link for this booking/)).toBeVisible();
    // The refusal names no address, so the diver's own is not on the page.
    await expect(page.locator("body")).not.toContainText("nemo-");
    // Tapping again can never change a cancelled seat, so the button goes.
    await expect(page.getByRole("button", { name: diver("ready.emailFreshLink") })).toHaveCount(0);

    // The seat is genuinely back on the boat: six seats read as six again.
    await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
    await expect(
      page
        .getByRole("list", { name: diver("schedule.tripListLabel") })
        .locator("li")
        .filter({ hasText: title }),
    ).toContainText("6 seats");
  });
});

// story: READY-02
test("a tampered readiness token reveals nothing, and still leaves a door", async ({ page }) => {
  await page.goto("/ready/not-a-real-token");
  await expect(page.getByRole("heading", { name: /This link no longer works/ })).toBeVisible();
  // No shop to name, so DiveDay's own door rather than a dead end.
  await expect(page.getByRole("link", { name: diver("common.diveDayDoor") })).toHaveAttribute(
    "href",
    "/",
  );
});

// A forged course-forms link opens no form and falls back to the prep link.
test("a tampered course-forms link opens no form and falls back to the prep link", async ({
  page,
}) => {
  await page.goto("/ready/not-a-real-token/forms");
  await expect(page).toHaveURL(/\/ready\/not-a-real-token$/);
  await expect(page.getByRole("heading", { name: /This link no longer works/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Sign/ })).toHaveCount(0);
});

/**
 * The link sent the night before carries the packing list; site briefings
 * belong to the trip page (ADR 20260827-the-divers-thread, decisions 2 and 3).
 */
test("a booked diver's thread carries the packing list, and no briefing deck", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
  await page
    .getByRole("list", { name: diver("schedule.tripListLabel") })
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Molasses & French" })
    .getByRole("link")
    .first()
    .click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill("Ada Marlowe");
  await page.getByLabel("Email", { exact: true }).fill(`ada-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: /^Book/ }).click();
  await expect(page).toHaveURL(/\/ready\//);

  await expect(page.getByRole("heading", { name: diver("trip.packTitle") })).toBeVisible();
  // The suit: this page has no conditions card, so the packing list is the only
  // place it can say anything about the water.
  await expect(page.getByText(/most divers are comfortable in a 3 mm/i)).toBeVisible();
  await expect(page.getByText("Dive briefings")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Your two-tank plan" })).toHaveCount(0);

  await expect(threadStatus(page)).toHaveCount(1);
});

/**
 * The steps are one `<details name>` accordion, so a deep link lands on a closed
 * step unless `AutoOpenDetails` opens it; the browser's reveal does not cover a
 * client-side route change.
 */
test("a link into one step of the thread opens that step", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
  await page
    .getByRole("list", { name: diver("schedule.tripListLabel") })
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Molasses & French" })
    .getByRole("link")
    .first()
    .click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill("Deep Linker");
  await page.getByLabel("Email", { exact: true }).fill(`deep-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: /^Book/ }).click();
  await expect(page).toHaveURL(/\/ready\//);

  const bare = new URL(page.url()).pathname;
  await page.goto(bare);
  await expect(page.locator("[data-thread-step] details[open]")).toHaveCount(1);
  await expect(page.locator('[data-thread-step="gear"] details')).not.toHaveAttribute("open", "");

  await page.goto(`${bare}#step-gear`);
  await expect(page.locator('[data-thread-step="gear"] details')).toHaveAttribute("open", "");
  // Opening one member of a `<details name>` group closes the rest.
  await expect(page.locator("[data-thread-step] details[open]")).toHaveCount(1);
});

/**
 * ADR 20260904-reef-all-the-way-down, D15, D19 and D14. No UI reaches this
 * state: `fit_stated_at` must predate the booking, so the `returningDiver` fact
 * is the only door to it.
 */
test("a returning diver is asked once, and answering one fact leaves the others alone", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const email = `returning-${e2eNow().getTime()}@example.com`;

  await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
  await page
    .getByRole("list", { name: diver("schedule.tripListLabel") })
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Molasses & French" })
    .getByRole("link")
    .first()
    .click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill("Rosa Delgado");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: /^Book/ }).click();
  await expect(page).toHaveURL(/\/ready\//);
  const thread = new URL(page.url()).pathname;

  await page.goto(thread);
  await expect(page.locator('[data-thread-step="gear"]')).toHaveCount(1);
  await expect(page.locator('[data-thread-step="changes"]')).toHaveCount(0);

  await seedFacts(request, [{ name: "returningDiver", email }]);

  await page.goto(thread);
  // Replaced rather than joined: one slot, one question.
  await expect(page.locator('[data-thread-step="changes"]')).toHaveCount(1);
  await expect(page.locator('[data-thread-step="gear"]')).toHaveCount(0);
  // The question is a step of the thread, not a thing that jumps the queue.
  await expect(threadStatus(page)).toContainText("of 4 done");
  await expect(threadStatus(page)).toContainText(diver("thread.next.signWaiver"));

  const changes = await openThreadStep(page, "changes");
  await expect(changes.getByText(diver("ready.changesSizesLabel"))).toBeVisible();
  await expect(changes.getByText(diver("ready.changesTanksLabel"))).toBeVisible();
  await expect(changes.getByText("Emergency contact")).toBeVisible();
  await expect(changes.getByText(/BCD M/)).toBeVisible();
  await expect(changes.getByText(fitKeptByCrewKeikoBCDMCopy)).toBeVisible();
  await expect(changes.getByText(/Marisol Vega/)).toBeVisible();

  const before = await threadStatus(page).innerText();

  await changes.getByRole("button", { name: diver("ready.changesNothing") }).click();
  await expect(page.getByText(diver("ready.savedChanges"))).toBeVisible();
  // No new sentence for one fact, and nothing saying "you confirmed".
  await expect(page.locator('[data-thread-step="changes"]')).toContainText(
    diver("ready.gearOnFile"),
  );
  expect(await threadStatus(page).innerText()).not.toBe(before);

  // A post to one fact may never reach another's columns. Each fact is its own
  // `<details>` inside the step, so wait on that door's `open` attribute.
  const reopened = await openThreadStep(page, "changes");
  const tanks = reopened
    .locator("details")
    .filter({ hasText: diver("ready.tanksLegend") })
    .first();
  await tanks.locator(":scope > summary").click();
  await expect(tanks).toHaveAttribute("open", "");
  await tanks.getByLabel(diver("ready.tanksLegend")).selectOption("on");
  await tanks.getByRole("button", { name: diver("ready.saveChange") }).click();
  await expect(page.getByText(diver("ready.savedTanks"))).toBeVisible();

  const after = await openThreadStep(page, "changes");
  await expect(after.getByText(diver("ready.tanksNitrox")).first()).toBeVisible();
  await expect(after.getByText(/BCD M/)).toBeVisible();
  await expect(after.getByText(/Marisol Vega/)).toBeVisible();
});
