import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { installExtensionStandIn } from "./extension-stand-in";
import { expect, signedInAsOwner, test } from "./fixtures";
import { e2eNow } from "./helpers";
import { rosterRow } from "./roster-helpers";
import { findTripOnBoard, openNewGuestForm, openTripTab } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

signedInAsOwner();

const SHOP = "blue-mantis";

/**
 * **"Check eLearning with PADI", done by the DiveDay browser extension**
 * (H-20261008-padi-elearning-check).
 *
 * The installed extension is `agency-check-extension.spec.ts`'s; this covers
 * the app's side of the answer, and the PADI Pros' Site is not ours to
 * hit from a test. So this stands in for it at the one seam the app sees: the
 * marker on `<html>` and the `postMessage` request and reply
 * (`src/lib/certifications/cert-check-extension.ts`). The reply is the text PADI's page might
 * show for the student it was asked about; the verdict, the materials tick
 * and the Undo are the real ones.
 */
async function installFakeExtension(page: Page) {
  await installExtensionStandIn(page);
  await page.addInitScript(() => {
    window.addEventListener("message", (event) => {
      const data = event.data;
      if (data?.source !== "diveday-page" || data.type !== "elearning-check") return;
      const { firstName, lastName, email, courseTitle } = data.query;
      window.postMessage(
        {
          source: "diveday-cert-check",
          type: "agency-check-result",
          requestId: data.requestId,
          ok: true,
          pageText: `Student\tEmail\tCourse\tStatus\n${firstName} ${lastName}\t${email}\t${courseTitle} Online\tComplete`,
        },
        window.location.origin,
      );
    });
  });
}

test("PADI showing the eLearning finished ticks the student's materials, and Undo takes it back", async ({
  page,
}) => {
  test.setTimeout(45_000);
  await installFakeExtension(page);

  const trip = await findTripOnBoard(page, SHOP, /Open Water Diver — three-day course/);
  await trip.click();
  await openTripTab(page, "Trip");

  // A new student on the session: a name and the email PADI knows them by.
  const student = `Lena Ortiz${e2eNow().getTime()}`;
  await openNewGuestForm(page);
  await page.getByLabel("Full name").fill(student);
  await page.getByLabel("Email").fill(`lena-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);

  const row = await rosterRow(page, student);
  // The folio exposes the actual materials state through its next action.
  const markDone = row.getByRole("button", {
    name: staff("trips.roster.materialsMarkDone"),
    exact: true,
  });
  const markNotDone = row.getByRole("button", {
    name: staff("trips.roster.materialsMarkNotDone"),
    exact: true,
  });
  await expect(markDone).toBeVisible();
  await expect(markNotDone).toHaveCount(0);

  await row.getByRole("button", { name: staff("trips.roster.elearningCheck.check") }).click();

  const toast = page
    .getByRole("status")
    .filter({ hasText: staff("trips.roster.elearningCheck.complete") });
  await expect(toast).toBeVisible();
  await expect(markDone).toHaveCount(0);
  await expect(markNotDone).toBeVisible();
  await expect(row.getByText(/^Materials done ·/)).toBeVisible();

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(markDone).toBeVisible();
  await expect(markNotDone).toHaveCount(0);
  await expect(row.getByText(/^Materials done ·/)).toHaveCount(0);
});
