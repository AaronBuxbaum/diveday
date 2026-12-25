import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { clearCourseForms } from "./course-form-only";
import { requireCourseForm, writeCourseForm } from "./course-session-helpers";
import { decodeQrDataUrl } from "./decode-qr";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { counterPath, daysFromNow, e2eNow } from "./helpers";
import { guestAction, openBookingActions, rosterRow } from "./roster-helpers";
import {
  addDiverFormPath,
  createTrip,
  openTripAbout,
  seededTripId,
  tripPathByTitle,
} from "./trip-page-helpers";

const staff = staffTranslator("en-US");

// The image itself is a bearer credential; do not retain screenshots or traces.
test.use({ screenshot: "off", trace: "off" });
signedInAsOwner();

const diver = diverTranslator("en-US");

/** A counter code opens straight to its form on any phone (#4064). */
async function openCounterCode(phone: Page) {
  await expect(phone.getByLabel(diver("waiver.typeFullName"))).toBeVisible();
  // The form is server-drawn first; a press before React owns it can be lost.
  await expect(
    phone.locator('[data-testid="counter-time-left"][data-hydrated="true"]'),
  ).toHaveCount(1);
}

test("a minor scans their own waiver on a signed-out phone and a guardian signs", async ({
  page,
  browser,
  workerBaseURL,
}) => {
  test.setTimeout(60_000);
  const tripId = await seededTripId(page, "blue-mantis", "Two-Tank Reef — Molasses & French");
  await page.goto(addDiverFormPath("blue-mantis", tripId));
  await page.getByRole("button", { name: staff("divers.page.party.add") }).click();
  const child = page.getByRole("group", { name: "Person 2" });
  await child.getByLabel(staff("divers.page.fullNameLabel")).fill("Sky Lagoon");
  await child.getByLabel(/Under 18/).check();
  await page.getByRole("button", { name: staff("divers.page.party.add") }).click();
  await page
    .getByRole("group", { name: "Person 3" })
    .getByLabel(staff("divers.page.fullNameLabel"))
    .fill("Chris Lagoon");
  await page.getByLabel(staff("divers.page.fullNameLabel")).first().fill("Alex Lagoon");
  await expect(page.getByLabel(staff("divers.page.fullNameLabel")).first()).toHaveValue(
    "Alex Lagoon",
  );
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await expect(page).toHaveURL(/\/party\/[0-9a-f-]{36}\/waivers\?reached=/);
  await expect(page.getByText(staff("trips.partyWaiverQueue.guardian"))).toBeVisible();
  await page.getByRole("button", { name: "Show waiver QR code for Sky Lagoon" }).click();
  const dialog = page.getByRole("dialog", { name: staff("trips.partyWaiverQueue.title") });
  // A minor's code waits until the desk says a parent or guardian is at the counter (#3986).
  await dialog
    .getByRole("button", { name: staff("trips.partyWaiverQueue.guardianConfirm") })
    .click();
  const src = await dialog.getByRole("img").getAttribute("src");
  const url = new URL(await decodeQrDataUrl(src));
  if (!url.pathname.startsWith("/waivers/")) throw new Error("unexpected QR destination");
  const phoneContext = await browser.newContext({
    baseURL: workerBaseURL,
    storageState: { cookies: [], origins: [] },
  });
  try {
    const phone = makeActivitySafe(await phoneContext.newPage());
    await phone.goto(url.pathname).catch(() => {
      throw new Error("minor waiver navigation failed");
    });
    await openCounterCode(phone);
    await expect(
      phone.getByRole("heading", { name: diver("waiver.guardianHeading") }),
    ).toBeVisible();
    // Any phone opens the code all departure day, say after a dead battery (#4064).
    const otherPhone = await browser.newContext({
      baseURL: workerBaseURL,
      storageState: { cookies: [], origins: [] },
    });
    const second = makeActivitySafe(await otherPhone.newPage());
    await second.goto(url.pathname);
    await expect(
      second.getByRole("heading", { name: diver("waiver.guardianHeading") }),
    ).toBeVisible();
    await otherPhone.close();
    await dialog.getByRole("button", { name: staff("trips.partyWaiverQueue.close") }).click();
    await phone.getByLabel(diver("waiver.typeFullName")).fill("Sky Lagoon");
    await phone.getByLabel(diver("waiver.agreementCheckbox")).check();
    const no = phone.getByRole("radio", { name: diver("waiver.answerNo") });
    await expect(no).not.toHaveCount(0);
    for (const radio of await no.all()) await radio.check();
    await phone.getByLabel(diver("waiver.guardianName")).fill("Morgan Lagoon");
    await phone.getByLabel("Relationship to Sky Lagoon").selectOption("parent");
    // The tap that follows a saved step: its press blurs the last field, which
    // clears "Saved."; the line it sat on must stay, or the page moves under
    // the finger and the box is missed (main run 42344092796).
    await expect(
      phone.getByRole("status").filter({ hasText: diver("waiver.counter.saved") }),
    ).toBeVisible();
    await phone.getByLabel("I am this diver’s parent or legal guardian", { exact: false }).check();
    await phone.getByRole("button", { name: diver("waiver.signButton") }).click();
    await expect(
      phone.getByRole("heading", { name: staff("trips.partyWaiverQueue.signed") }),
    ).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Show waiver QR code for Alex Lagoon" }).click();
    const leadDialog = page.getByRole("dialog", { name: staff("trips.partyWaiverQueue.title") });
    const leadSrc = await leadDialog.getByRole("img").getAttribute("src");
    const leadPath = new URL(await decodeQrDataUrl(leadSrc, "lead QR")).pathname;
    await phone.goto(leadPath).catch(() => {
      throw new Error("lead waiver navigation failed");
    });
    await openCounterCode(phone);
    await leadDialog.getByRole("button", { name: staff("trips.partyWaiverQueue.close") }).click();
    await phone.getByLabel(diver("waiver.typeFullName")).fill("Alex Lagoon");
    await phone.getByLabel(diver("waiver.agreementCheckbox")).check();
    const leadNo = phone.getByRole("radio", { name: diver("waiver.answerNo") });
    await expect(leadNo).not.toHaveCount(0);
    for (const radio of await leadNo.all()) await radio.check();
    await phone.getByRole("button", { name: diver("waiver.signButton") }).click();
    await expect(
      phone.getByRole("heading", { name: staff("trips.partyWaiverQueue.signed") }),
    ).toBeVisible();
    expect(new URL(phone.url()).pathname.startsWith("/waivers/")).toBe(true);
    await expect(phone.locator('a[href^="/ready/"]')).toHaveCount(0);
    await phone.reload().catch(() => {
      throw new Error("lead waiver reload failed");
    });
    await expect(phone.locator('a[href^="/ready/"]')).toHaveCount(0);
    await page.reload();
    const row = page.getByRole("listitem").filter({ hasText: "Sky Lagoon" });
    await expect(
      row.getByText(staff("trips.partyWaiverQueue.signed"), { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Show waiver QR code for Chris Lagoon" }).click();
    const thirdDialog = page.getByRole("dialog", { name: staff("trips.partyWaiverQueue.title") });
    const thirdSrc = await thirdDialog.getByRole("img").getAttribute("src");
    const thirdPath = new URL(await decodeQrDataUrl(thirdSrc, "third QR")).pathname;
    await phone.goto(thirdPath).catch(() => {
      throw new Error("third waiver navigation failed");
    });
    await openCounterCode(phone);
    await expect(phone.getByLabel(diver("waiver.typeFullName"))).toBeVisible();
    await thirdDialog.getByRole("button", { name: "Close" }).click();
    await page.getByRole("link", { name: staff("trips.partyWaiverQueue.back") }).click();
    await expect(page).toHaveURL(counterPath("blue-mantis", tripId));
    const thirdRow = await rosterRow(page, "Chris Lagoon");
    await openBookingActions(thirdRow);
    await guestAction(thirdRow, "Cancel booking");
    await thirdRow
      .getByRole("button", { name: staff("trips.roster.removeBookingConfirmButton") })
      .click();
    await expect(page.getByRole("status")).toContainText(
      staff("divers.file.sentKind.booking_cancelled"),
    );
    await phone.reload().catch(() => {
      throw new Error("cancelled waiver reload failed");
    });
    // A counter code is the seat's, and a cancelled seat has none to sign
    // (ADR 20261105-waiver-folds-into-the-thread, layer 4): the open form the
    // phone held a moment ago becomes the dead-link card, with nothing to sign.
    await expect(
      phone.getByRole("heading", { name: diver("common.deadLinkHeading") }),
    ).toBeVisible();
    await expect(phone.getByLabel(diver("waiver.typeFullName"))).toHaveCount(0);
    await expect(page.locator("#roster").getByText("Chris Lagoon")).toHaveCount(0);
  } finally {
    await phoneContext.close();
  }
});

test("a counter waiver receipt stays scoped when course forms are still outstanding", async ({
  page,
  browser,
  workerBaseURL,
}) => {
  test.setTimeout(90_000);
  const title = "Course statement for counter waiver";
  await writeCourseForm(
    page,
    title,
    "I will follow the instructor's plan for every in-water session.",
  );
  await clearCourseForms(page, "open-water-diver");
  await requireCourseForm(page, "open-water-diver", title);
  const courseTitle = `Counter course ${e2eNow().getTime()}`;
  // An earlier schedule draft can be restored by the desk. Clear it before
  // the fixture fills the new session, so it cannot overwrite its fields.
  await page.goto("/shop/blue-mantis/schedule/board?add=full");
  await page.locator('select[name="courseId"]').selectOption({ label: "Open Water Diver" });
  const startOver = page.getByRole("button", { name: "Start over" });
  if (await startOver.isVisible()) {
    await startOver.click();
    await expect(startOver).toHaveCount(0);
  }
  await createTrip(page, {
    course: "Open Water Diver",
    title: courseTitle,
    date: daysFromNow(1),
    departsAt: "18:00",
    returnsAt: "20:00",
  });
  const tripPath = await tripPathByTitle(page, "blue-mantis", new RegExp(`^${courseTitle}$`));
  await page.goto(tripPath);
  await openTripAbout(page);
  await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await page.getByLabel(staff("trips.crew.assignLabel")).selectOption({ label: "Marcus Webb" });
  await expect(page.getByRole("button", { name: "Unassign Marcus Webb" })).toBeVisible();
  const tripId = new URL(tripPath, workerBaseURL).pathname.split("/").at(-1);
  if (!tripId) throw new Error("course departure missing");
  await page.goto(addDiverFormPath("blue-mantis", tripId));
  await page.getByRole("button", { name: staff("divers.page.party.add") }).click();
  await page
    .getByRole("group", { name: "Person 2" })
    .getByLabel(staff("divers.page.fullNameLabel"))
    .fill("Morgan Course");
  await page.getByLabel(staff("divers.page.fullNameLabel")).first().fill("Alex Course");
  await expect(page.getByLabel(staff("divers.page.fullNameLabel")).first()).toHaveValue(
    "Alex Course",
  );
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await expect(page).toHaveURL(/\/party\/[0-9a-f-]{36}\/waivers\?reached=/);
  await page.getByRole("button", { name: "Show waiver QR code for Alex Course" }).click();
  const dialog = page.getByRole("dialog", { name: staff("trips.partyWaiverQueue.title") });
  const src = await dialog.getByRole("img").getAttribute("src");
  const decoded = await decodeQrDataUrl(src);
  const phoneContext = await browser.newContext({
    baseURL: workerBaseURL,
    storageState: { cookies: [], origins: [] },
  });
  try {
    const phone = makeActivitySafe(await phoneContext.newPage());
    await phone.goto(new URL(decoded).pathname).catch(() => {
      throw new Error("course waiver navigation failed");
    });
    await openCounterCode(phone);
    await dialog.getByRole("button", { name: staff("trips.partyWaiverQueue.close") }).click();
    await phone.getByLabel(diver("waiver.typeFullName")).fill("Alex Course");
    await phone.getByLabel(diver("waiver.agreementCheckbox")).check();
    const no = phone.getByRole("radio", { name: "No" });
    await expect(no).not.toHaveCount(0);
    for (const radio of await no.all()) await radio.check();
    await phone.getByRole("button", { name: "Sign waiver" }).click();
    await expect(
      phone.getByRole("heading", { name: staff("trips.partyWaiverQueue.signed") }),
    ).toBeVisible();
    await expect(phone.getByText(diver("capability.waiverDone"))).toHaveCount(0);
    await expect(phone.locator('a[href^="/ready/"]')).toHaveCount(0);
    await page.getByRole("link", { name: staff("trips.partyWaiverQueue.back") }).click();
    await expect(
      (await rosterRow(page, "Alex Course")).locator("[data-course-forms-owed]"),
    ).toHaveCount(1);
  } finally {
    await phoneContext.close();
  }
});
