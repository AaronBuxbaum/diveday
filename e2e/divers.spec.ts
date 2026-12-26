import { DEMO_SHOP_SLUG } from "../src/db/demo/demo-shop";
import { PAGE_SIZE } from "../src/db/platform/paging";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { manifestRow, openManifestPerson, personPanel } from "./deck-helpers";
import { openIfClosed } from "./dom-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow, openDiverFileGroup } from "./helpers";
import { guestAction, guestFact, openRosterDetails, rosterRow } from "./roster-helpers";
import {
  createTrip,
  openNewGuestForm,
  openTripFromBoard,
  openTripTab,
  tripPathByTitle,
} from "./trip-page-helpers";

const diver = diverTranslator("en-US");

const SHOP = DEMO_SHOP_SLUG;
const staffCopy = staffTranslator("en-US");

signedInAsOwner();

test("staff opens a diver from the roster row and can reach them from the header", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/divers");
  // The roster is well past one page: search rather than assume she is on the first.
  await page
    .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
    .fill("Priya Sharma");

  // The row is the door: one stretched link named for the diver.
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();

  // Contact details are one tap from the front desk: mail the diver or call them.
  const header = page.locator("header").filter({ visible: true }).last();
  await expect(header.locator('a[href^="mailto:"]').filter({ visible: true })).toBeVisible();
  await expect(header.locator('a[href^="tel:"]').filter({ visible: true })).toBeVisible();
});

/** The story is one ledger: a seat appears once, soonest first, and a departure ahead opens the manifest. */
test("a diver's record tells one story, and a departure still ahead opens the manifest", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/divers");
  await page
    .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
    .fill("Priya Sharma");
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();

  const story = page.getByRole("region", { name: staffCopy("divers.story.heading") });
  await expect(story).toBeVisible();
  await story.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+\/manifest$/);
});

/** The story leads with what is still ahead: one chronological run, not two lists. */
test("a diver's record puts the boat they are on at the top of the story", async ({ page }) => {
  await page.goto("/shop/blue-mantis/divers?q=Priya");
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();

  const story = page.getByRole("region", { name: staffCopy("divers.story.heading") });
  await expect(story.getByRole("link").first()).toBeVisible();
});

/**
 * **The record's one idea, and its one primary** (ADR 20260827-people-not-lists): Add a booking is
 * its only filled control. A status fix is a fragment onto the control that does the work, so
 * "Verify it" scrolls to and focuses the Verify button with no JavaScript.
 */
test("the record leads with what is open, and offers exactly one primary act", async ({ page }) => {
  await page.goto("/shop/blue-mantis/divers?q=Priya");
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();

  // The retired spine, in both of its spellings.
  await expect(page.getByRole("navigation", { name: "Diver record" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Payments" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Specialty certifications" })).toHaveCount(0);

  // One primary, and it discloses the picker in place rather than navigating.
  const book = page.locator("summary", { hasText: staffCopy("divers.bookActivity.bookDeparture") });
  await expect(book).toBeVisible();
  await expect(
    page.getByLabel(staffCopy("divers.bookActivity.courseOrDiveLabel"), { exact: true }),
  ).toBeHidden();
  await book.click();
  await expect(
    page.getByLabel(staffCopy("divers.bookActivity.courseOrDiveLabel"), { exact: true }),
  ).toBeVisible();
});

test("later booking departures keep the selected diver and the picker open", async ({ page }) => {
  await page.goto("/shop/blue-mantis/divers?q=Priya");
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();
  const recordUrl = new URL(page.url());
  const personId = recordUrl.pathname.split("/").at(-1);
  await page
    .locator("summary", { hasText: staffCopy("divers.bookActivity.bookDeparture") })
    .click();
  const picker = page.getByRole("combobox", {
    name: staffCopy("divers.bookActivity.courseOrDiveLabel"),
  });
  await expect(picker).toBeVisible();
  await expect(picker.locator("option")).toHaveCount(PAGE_SIZE.section + 1);
  const firstIds = await picker
    .locator("option[value]:not([value=''])")
    .evaluateAll((options) => options.map((option) => option.getAttribute("value")));
  await picker.selectOption({ index: 1 });
  await page.getByRole("link", { name: staffCopy("divers.bookActivity.laterDepartures") }).click();
  await page.waitForURL(/bookingPage=2/);
  expect(new URL(page.url()).pathname).toBe(recordUrl.pathname);
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();
  await expect(picker).toBeVisible();
  await expect(picker).toHaveValue("");
  const bookingForm = page.locator("form").filter({ has: picker });
  await expect(bookingForm.locator('input[name="personId"]')).toHaveValue(personId ?? "");
  const laterIds = await picker
    .locator("option[value]:not([value=''])")
    .evaluateAll((options) => options.map((option) => option.getAttribute("value")));
  expect(laterIds.length).toBeGreaterThan(0);
  expect(laterIds.length).toBeLessThanOrEqual(PAGE_SIZE.section);
  expect(laterIds.some((id) => firstIds.includes(id))).toBe(false);
  await page
    .getByRole("link", { name: staffCopy("divers.bookActivity.earlierDepartures") })
    .click();
  await page.waitForURL(/bookingPage=1/);
  await expect(picker).toBeVisible();
  expect(
    await picker
      .locator("option[value]:not([value=''])")
      .evaluateAll((options) => options.map((option) => option.getAttribute("value"))),
  ).toEqual(firstIds);
});

/** **Fix a diver before the boat**: each gap is said once, by the file row whose door fixes it (`splitDiverStatus`). */
test("a diver's gaps are each said once, in the file row whose door fixes them", async ({
  page,
}) => {
  await page.goto(`/shop/${SHOP}/divers?q=Amir`);
  await page.getByRole("link", { name: /Amir Haddad/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Amir Haddad" })).toBeVisible();

  // Nothing above the file restates it.
  await expect(page.getByRole("list", { name: staffCopy("divers.status.ariaLabel") })).toHaveCount(
    0,
  );
  await expect(page.getByText(/No emergency contact/)).toHaveCount(1);

  // The release keeps him off a departure, so its row names it and is already open.
  const waiver = page.getByTestId("diver-file-group-waiver");
  await expect(waiver.locator("summary")).toContainText(staffCopy("divers.stats.waiverNotSigned"));
  await expect(waiver.locator("summary")).toContainText("Can’t board");
  await expect(
    waiver.getByRole("button", { name: staffCopy("divers.stats.sendWaiverViaEmail") }),
  ).toBeVisible();

  // The contact gap is a warning, not a blocker: its door stays shut until tapped.
  const contact = page.getByRole("region", { name: staffCopy("divers.details.label") });
  await contact.getByText(staffCopy("divers.details.label"), { exact: true }).click();
  await expect(
    contact.getByLabel(staffCopy("divers.header.emergencyContactNameLabel")),
  ).toBeVisible();
});

test("a diver note is shared with the live boat manifest", async ({ page }) => {
  const note = `Briefing note ${e2eNow().getTime()}`;

  await page.goto(`/shop/${SHOP}/divers?q=Priya`);
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();

  // The notes group opens itself only for a diver who already has notes.
  await openDiverFileGroup(page, "Diver notes");
  const notes = page.getByRole("region", { name: staffCopy("divers.notes.heading") });
  await notes.getByLabel(staffCopy("divers.notes.addLabel")).fill(note);
  await notes.getByRole("button", { name: staffCopy("divers.notes.add") }).click();
  await expect(notes).toContainText(note);

  await page
    .getByRole("region", { name: staffCopy("divers.story.heading") })
    .getByRole("link")
    .first()
    .click();
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+\/manifest$/);
  // The desk's note reads in the person's own panel, one tap from the row.
  const row = await manifestRow(page, "Priya Sharma");
  await openManifestPerson(row);
  await expect(
    personPanel(page).getByText(staffCopy("divers.notes.heading"), { exact: true }),
  ).toBeVisible();
  await expect(personPanel(page)).toContainText(note);
});

// This prints on the manifest. Both entry points, the incomplete-entry failure, and the diver's record
// sharing the roster's value.
test("staff record and correct a diver's emergency contact from the roster and the diver record, and it prints on the manifest", async ({
  page,
}) => {
  // Three navigations, a two-round contact save and a record round trip.
  test.setTimeout(30_000);
  const stamp = e2eNow().getTime();
  const title = `Contact Capture Run ${stamp}`;
  const diverName = `Contact Diver ${stamp}`;

  await createTrip(page, {
    shopSlug: SHOP,
    title,
    date: daysFromNow(5),
    departsAt: "09:00",
    returnsAt: "12:00",
  });

  const tripPath = await tripPathByTitle(page, SHOP, title);
  await page.goto(`${tripPath}`);
  await openNewGuestForm(page);
  await page.getByLabel("Full name").fill(diverName);
  await page.getByLabel("Email").fill(`contact-${stamp}@example.com`);
  await page.getByRole("button", { name: staffCopy("trips.addDiver.addToTrip") }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
  await expect(
    page.getByRole("alert").filter({ hasText: staffCopy("trips.notices.diverAdded") }),
  ).toContainText(staffCopy("trips.notices.diverAdded"));

  const card = await rosterRow(page, diverName);
  await expect(
    card.getByText("Emergency contact · Not on file").filter({ visible: true }),
  ).toBeVisible();

  // A name with no phone is not a reachable contact, and the save must say so.
  await openRosterDetails(card);
  await openIfClosed(guestFact(card, "Emergency contact"));
  await card.getByLabel("Contact name").fill("Robin Diver");
  await card.getByRole("button", { name: "Save contact" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: /name and a phone number/ }),
  ).toBeVisible();
  // Still reads as missing — a half-entered contact is not "on file".
  await expect(
    card.getByText("Emergency contact · Not on file").filter({ visible: true }),
  ).toBeVisible();

  // Complete it. The refusal held the row and its form open.
  await card.getByLabel("Contact name").fill("Robin Diver");
  await card.getByLabel("Contact phone").fill("+1 305 555 0166");
  await card.getByRole("button", { name: "Save contact" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: staffCopy("trips.notices.contactSaved") }),
  ).toBeVisible();
  await expect(
    card.getByText("Robin Diver · +1 305 555 0166").filter({ visible: true }),
  ).toBeVisible();

  // The diver's record reads the same columns: one write path whoever fills it in.
  await guestAction(card, staffCopy("trips.folio.openProfile"));
  await page.getByText(staffCopy("divers.details.label"), { exact: true }).click();
  await expect(page.getByLabel(staffCopy("divers.header.emergencyContactNameLabel"))).toHaveValue(
    "Robin Diver",
  );
  await expect(page.getByLabel(staffCopy("divers.header.emergencyContactPhoneLabel"))).toHaveValue(
    "+1 305 555 0166",
  );

  // Staff correct a wrong entry directly on the diver record.
  await page.getByLabel(staffCopy("divers.header.emergencyContactNameLabel")).fill("Casey Diver");
  await page.getByRole("button", { name: staffCopy("divers.header.saveDetails") }).click();
  await expect(page.getByRole("status")).toContainText(staffCopy("divers.notices.personSaved"));

  // On the manifest, behind the row's person panel (the print copy always carries it). Reference text,
  // never a `tel:` link: no call buttons on the boat.
  await page.goto(`${tripPath}/manifest`);
  const manifestDiverRow = await manifestRow(page, diverName);
  await openManifestPerson(manifestDiverRow);
  await expect(personPanel(page).getByText("Casey Diver ·")).toBeVisible();
  await expect(personPanel(page).locator('a[href^="tel:"]')).toHaveCount(0);
});

/**
 * **Which contacts a Guests card shows unasked**: a missing one is work, in the open; one on file is a
 * fact behind a tap. Asserted per card rather than by height, which any copy change would move.
 */
test("a Guests card shows an emergency contact only when it is missing", async ({ page }) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Trip");

  // Nadia Petrov is seeded with no contact.
  const missing = await rosterRow(page, "Nadia Petrov");
  // One warning line under her name, and the form behind her row.
  await expect(
    missing.getByText("Emergency contact · Not on file").filter({ visible: true }),
  ).toBeVisible();
  await openRosterDetails(missing);
  await expect(guestFact(missing, "Emergency contact").locator("> summary")).toContainText(
    staffCopy("divers.certifications.agencyCheck.listed.add"),
  );

  // Tom Okafor has one on file, one tap away.
  await page.goto(page.url().replace(/#.*$/, ""));
  await expect(page.getByText(/Ngozi Okafor/)).toHaveCount(0);
  const onFile = await rosterRow(page, "Tom Okafor");
  await openRosterDetails(onFile);
  await expect(onFile.getByText(/Ngozi Okafor/).filter({ visible: true })).toBeVisible();
});

/**
 * The roster's shared pager (ADR 20260803-one-pagination-model), walked forward. The last line is the
 * point: a pager that moves the URL and leaves the rows alone would satisfy the rest.
 */
test("the roster pages forward, and page two is not page one", async ({ page }) => {
  // Three blocking server navigations (`?page=` is search-param data no App Shell carries) plus the reset.
  test.setTimeout(30_000);
  await page.goto("/shop/blue-mantis/divers");
  const pager = page.getByRole("navigation", { name: staffCopy("shared.pager.label") });
  // The demo roster is past one page, so a missing pager is the regression.
  await expect(pager).toBeVisible();
  await expect(pager).toContainText(/Page 1 of \d+/);

  // The link's accessible name is the diver's: the row text sits behind the stretched overlay.
  const firstName = await page.locator("main ul li a").first().getAttribute("aria-label");

  await pager.getByRole("link", { name: staffCopy("shared.pager.next") }).click();
  // A page turn is a blocking navigation. `domcontentloaded`, not `load`: the offline-manifest poll and
  // the shell's RSC prefetches hold `load` open long after the turn committed, and everything below
  // auto-waits for its content.
  await page.waitForURL(/[?&]page=2/, { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("navigation", { name: staffCopy("shared.pager.label") }),
  ).toContainText("Page 2 of");
  // Different divers: a pager that moves the URL and not the rows would pass everything above.
  expect(await page.locator("main ul li a").first().getAttribute("aria-label")).not.toBe(firstName);
});

/**
 * **Previous** goes back one page, to the page you came from rather than the top. Starts on page two by
 * URL, to keep this test to the one question.
 */
test("back one page is the page you came from, not the top", async ({ page }) => {
  await page.goto("/shop/blue-mantis/divers?page=2");
  const pager = page.getByRole("navigation", { name: staffCopy("shared.pager.label") });
  await expect(pager).toContainText("Page 2 of");
  const secondName = await page.locator("main ul li a").first().getAttribute("aria-label");

  await pager.getByRole("link", { name: staffCopy("shared.pager.next") }).click();
  // `domcontentloaded`, as above: the shell's background polls hold `load` open.
  await page.waitForURL(/[?&]page=3/, { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("navigation", { name: staffCopy("shared.pager.label") }),
  ).toContainText("Page 3 of");

  await page
    .getByRole("navigation", { name: staffCopy("shared.pager.label") })
    .getByRole("link", { name: staffCopy("shared.pager.previous") })
    .click();
  await page.waitForURL(/[?&]page=2/, { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("navigation", { name: staffCopy("shared.pager.label") }),
  ).toContainText("Page 2 of");
  expect(await page.locator("main ul li a").first().getAttribute("aria-label")).toBe(secondName);
});

/** **A search resets to the first page** rather than stranding the reader on a page the result does not have. */
test("a search from a later page comes back to the first", async ({ page }) => {
  await page.goto("/shop/blue-mantis/divers?page=2");
  await expect(
    page.getByRole("navigation", { name: staffCopy("shared.pager.label") }),
  ).toContainText("Page 2 of");

  await page
    .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
    .fill("Priya Sharma");
  await expect(page.getByRole("link", { name: "Priya Sharma", exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/page=/);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  /** **One rendering at every width** (ADR 20260827-people-not-lists): the ledger at 390 is the ledger at 1440. */
  test("the roster is one ledger at 390, and the row still opens the diver", async ({ page }) => {
    await page.goto("/shop/blue-mantis/divers");
    await page
      .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
      .fill("Priya Sharma");

    const row = page.getByRole("link", { name: "Priya Sharma", exact: true });
    await expect(row).toHaveCount(1);
    await expect(page.getByRole("table")).toHaveCount(0);
    // Her letter heads her run, once: the shared fact belongs to the group header.
    await expect(page.getByRole("heading", { level: 2, name: "P", exact: true })).toHaveCount(1);

    await row.click();
    await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();
  });
});

/**
 * **Delete, find, restore** (ADR 20260820-every-delete-is-soft): the Deleted view puts back a diver
 * deleted yesterday, without touching the undo toast.
 */
test("staff delete a diver, find them again in the Deleted view, and restore them", async ({
  page,
}) => {
  // Three navigations, a delete, a filtered search and a restore.
  test.setTimeout(30_000);
  const stamp = e2eNow().getTime();
  const diverName = `Deletable Diver ${stamp}`;

  await page.goto(`/shop/${SHOP}/divers`);
  await page
    .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
    .fill(diverName);
  await page
    .getByRole("button", { name: staffCopy("divers.list.addDiverAction"), exact: true })
    .click();
  await expect(page).toHaveURL(/\/divers\/[0-9a-f-]+(\?edit=1)?$/);
  await expect(page.getByRole("heading", { level: 1, name: diverName })).toBeVisible();
  const recordUrl = page.url().split("?")[0] ?? "";

  // Delete them from their own record.
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: staffCopy("divers.record.menuLabel") }).click();
  await page.getByRole("button", { name: staffCopy("divers.remove.removeDiver") }).click();
  // The undo toast is left alone: this spec is the path that works once it is gone.
  await expect(page.getByText("Diver deleted")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();

  // Gone from the active roster, and not findable by searching it.
  await page.goto(`/shop/${SHOP}/divers`);
  await page
    .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
    .fill(diverName);
  await expect(page.getByText(staffCopy("divers.list.noDiversMatchView"))).toBeVisible();

  // The Deleted view is where they are, and search works inside it.
  await page.getByRole("link", { name: "Deleted", exact: true }).click();
  await expect(page).toHaveURL(/filter=removed/);
  const row = page.getByRole("listitem").filter({ hasText: diverName });
  await expect(row).toBeVisible();
  // The row carries nothing to press: actions on a diver live on the record.
  await expect(row.getByRole("button")).toHaveCount(0);

  // Their record still opens — the restore has to have somewhere to live.
  await page.goto(recordUrl);
  await expect(page.getByRole("heading", { level: 1, name: diverName })).toBeVisible();
  await expect(page.getByText(staffCopy("divers.removed.heading"))).toBeVisible();

  // Restore from the record, and they are back on the active roster.
  await page.getByRole("button", { name: staffCopy("divers.removed.restore") }).click();
  await expect(page.getByRole("status").filter({ hasText: "Diver restored" })).toBeVisible();
  await page.goto(`/shop/${SHOP}/divers`);
  await page
    .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
    .fill(diverName);
  await expect(page.getByRole("link", { name: diverName, exact: true })).toBeVisible();
});

/**
 * **Erasure is offered on a deleted record and nowhere else**: it has no undo, so deleting first makes
 * it a second decision (ADR 20260802-diver-data-erasure). Walked as an owner, the only role that may erase.
 */
// story: OWN-04
test("erase is absent on a live diver's record and appears once they are deleted", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const diverName = `Erasable Diver ${e2eNow().getTime()}`;

  await page.goto(`/shop/${SHOP}/divers`);
  await page
    .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
    .fill(diverName);
  await page.getByRole("button", { name: "Add diver", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: diverName })).toBeVisible();

  // Live: Delete is the only destructive act, and it sits in the record menu.
  await expect(page.getByRole("heading", { name: staffCopy("divers.erase.heading") })).toBeHidden();

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: staffCopy("divers.record.menuLabel") }).click();
  await page.getByRole("button", { name: staffCopy("divers.remove.removeDiver") }).click();
  await expect(page.getByText("Diver deleted")).toBeVisible();

  // Deleted: the record says so, and now offers the erase.
  await page.goto(`/shop/${SHOP}/divers?filter=removed&q=${encodeURIComponent(diverName)}`);
  await page.getByRole("link", { name: diverName, exact: true }).click();
  await expect(page.getByText(staffCopy("divers.removed.heading"))).toBeVisible();
  await expect(
    page.getByRole("heading", { name: staffCopy("divers.erase.heading") }),
  ).toBeVisible();
});

/**
 * **What the shop has done about this person**, on their record. A page of data exports, each
 * of them a line, takes Priya's seeded trail (`seed/diver-trail.ts`) past one page.
 */
test("a diver's record carries the shop's activity about them, paged", async ({ page }) => {
  await page.goto(`/shop/${SHOP}/divers?q=Priya`);
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();
  for (let copy = 0; copy < PAGE_SIZE.section; copy += 1) {
    expect((await page.request.get(`${page.url()}/export`)).ok()).toBe(true);
  }
  await page.reload();

  // Folded, a native `<details>`: reference a staffer scrolls to.
  const activity = page
    .locator("details")
    .filter({ hasText: staffCopy("divers.activity.heading") })
    .last();
  await activity.getByText(staffCopy("divers.activity.heading"), { exact: true }).click();
  // Seeded lines take the shape `recordTripActivity` writes.
  await expect(activity.getByRole("listitem").first()).toContainText("Priya Sharma");

  const firstLine = await activity.getByRole("listitem").first().textContent();
  await activity.getByRole("link", { name: "Next" }).click();
  await expect(page).toHaveURL(/activity=2/);
  // The pager's links carry `#activity`, so page two arrives with the group open.
  await expect(
    page
      .locator("details")
      .filter({ hasText: staffCopy("divers.activity.heading") })
      .last()
      .getByRole("listitem")
      .first(),
  ).not.toHaveText(firstLine ?? "");
});

/**
 * **An outcome belongs beside the control that earned it**: each group renders its own status, so the
 * assertion is about containment, not presence.
 */
test("a section's outcome renders inside that section, not in a banner at the top", async ({
  page,
}) => {
  test.setTimeout(30_000);

  await page.goto(`/shop/${SHOP}/divers?q=Priya`);
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();

  await openDiverFileGroup(page, "Gear and sizes");
  const gear = page.getByRole("region", { name: staffCopy("divers.mergePreview.groups.gear") });
  await gear.scrollIntoViewIfNeeded();
  // The two facts lead; the form is behind the group's one disclosure.
  await gear.getByText(staffCopy("divers.file.editSizes"), { exact: true }).click();
  await gear.getByLabel(staffCopy("divers.rentalFit.bcdSizeLabel")).fill("M");
  await gear.getByRole("button", { name: diver("rental.saveFit") }).click();

  // Scoped to the region: the same text elsewhere would not satisfy this.
  await expect(gear.getByText(staffCopy("divers.notices.profileSaved"))).toBeVisible();
  // And where the staffer is looking, not merely in the right subtree.
  await expect(gear.getByText(staffCopy("divers.notices.profileSaved"))).toBeInViewport();

  // A refusal lands on its box: this email belongs to another active diver in the demo shop.
  await page.getByText(staffCopy("divers.details.label"), { exact: true }).click();
  const detailsForm = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: staffCopy("divers.header.saveDetails") }) });
  await detailsForm.getByLabel("Email").fill("tom.okafor@mail.example");
  await detailsForm.getByRole("button", { name: staffCopy("divers.header.saveDetails") }).click();

  // On the control (`aria-invalid`/`aria-describedby`), inside the form.
  await expect(detailsForm.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
  await expect(detailsForm.getByRole("alert").first()).toContainText(
    "Another diver already uses that email",
  );
  // The refusal reopens its disclosure: an error inside a shut `<details>` is worse than a banner.
  await expect(detailsForm.getByLabel("Email")).toBeVisible();
});

/**
 * **The search row on a phone, where nothing may move**: typing must not mount a button that slides
 * the focused search box. A claim about geometry across a state change, which jsdom cannot lay out.
 */
test.describe("the divers search on a phone", () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test("keeps the add-diver door on screen from first paint, and the search box still", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/divers");
    const search = page.getByRole("searchbox", {
      name: staffCopy("divers.list.searchDiversLabel"),
    });
    await search.waitFor();

    // Nothing typed: the same words lead to the full form.
    const openForm = page.getByRole("link", { name: "Add diver" });
    await expect(openForm).toBeVisible();
    await expect(openForm).toHaveAttribute("href", "/shop/blue-mantis/divers?add=1");
    const before = await search.boundingBox();

    await search.fill("Nora");
    // Await the swap to a submit button, which makes the measurement deterministic.
    await expect(page.getByRole("button", { name: "Add diver" })).toBeVisible();
    await expect(openForm).toHaveCount(0);

    // The box a staffer is typing into is exactly where it was.
    expect(await search.boundingBox()).toEqual(before);
  });
});

/**
 * **The number on the screen finds the diver on the same screen**: the display and the search live in
 * different modules, so this searches with the exact string read off the page.
 */
test("a phone number read off a diver's record finds that diver in the roster search", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/divers");
  const search = page.getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") });
  await search.fill("Priya Sharma");
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();

  const header = page.locator("header").filter({ visible: true }).last();
  const printed = (
    await header.locator('a[href^="tel:"]').filter({ visible: true }).first().innerText()
  ).trim();
  // The grouped form, not the stored one: that difference is the whole assertion.
  expect(printed).toMatch(/\s/);

  await page.goto("/shop/blue-mantis/divers");
  await search.fill(printed);
  await expect(page.getByRole("link", { name: "Priya Sharma", exact: true })).toBeVisible();
});
