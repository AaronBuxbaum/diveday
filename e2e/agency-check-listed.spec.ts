import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { installExtensionStandIn } from "./extension-stand-in";
import { expect, signedInAsOwner, test } from "./fixtures";
import { openDiverFileGroup } from "./helpers";
import { rosterRow } from "./roster-helpers";
import { addReturningGuest, findTripOnBoard, openTripTab } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

signedInAsOwner();

async function showAllGuests(page: Page) {
  const all = page.getByRole("button", { name: staff("trips.fixList.allGuests"), exact: true });
  if (await all.count()) await all.click();
}

const SHOP = "blue-mantis";
/** A seeded diver on this departure whose SSI card is still pending (`seed/divers.ts`, index 34). */
const SEEDED_DIVER = "Tyler Brooks";
const DEPARTURE = /Two-Tank Reef — French Reef/;
const LEAD = "NAUI also shows these certifications. Add them? Each waits for Mark certified.";
const ADDED = "Added";

/**
 * **The other cards the agency's page lists, after a match** (layer 3 of ADR
 * 20261008-cert-check-extension).
 *
 * As in `agency-check.spec.ts` (the installed extension is
 * `agency-check-extension.spec.ts`'s), the agencies' pages are not ours to hit, so this stands in for it at the one
 * seam the app sees: the marker on `<html>` and the `postMessage` request and
 * reply. NAUI's page here names the diver, their birth date and their level, then
 * their nitrox and Deep cards. The verdict, the offer, the write and the
 * one-tap confirm are the real ones.
 */
async function installFakeExtension(page: Page) {
  await installExtensionStandIn(page);
  await page.addInitScript(() => {
    window.addEventListener("message", (event) => {
      const data = event.data;
      if (data?.source !== "diveday-page" || data.type !== "agency-check") return;
      const name = `${data.query.firstName} ${data.query.lastName}`;
      window.postMessage(
        {
          source: "diveday-cert-check",
          type: "agency-check-result",
          requestId: data.requestId,
          ok: true,
          pageText: [
            "NAUI certification lookup",
            name,
            "Date of Birth: 04/12/1990",
            "Open Water Diver",
            "Enriched Air Nitrox Diver · Deep Diver",
          ].join("\n"),
        },
        window.location.origin,
      );
    });
  });
}

/** A diver with a birth date and pending NAUI card, captured on their record. */
async function newDiverWithPendingCard(page: Page, prefix: string) {
  const stamp = Date.now();
  const name = `${prefix} Listed${stamp}`;
  await page.goto(`/shop/${SHOP}/divers`);
  await page.getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") }).fill(name);
  await page.getByRole("button", { name: "Add diver", exact: true }).click();
  await expect(page).toHaveURL(/\/divers\/[0-9a-f-]+(\?edit=1)?$/);
  await page.getByLabel(staff("divers.header.dateOfBirthLabel")).fill("1990-04-12");
  await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
  await expect(page.getByRole("status")).toContainText(staff("divers.notices.personSaved"));
  const group = await openDiverFileGroup(page, "Certification records");
  await group.getByText(staff("divers.certifications.addCard"), { exact: true }).click();
  const form = page
    .locator("form", {
      has: page.getByRole("button", {
        name: staff("divers.certifications.captureForReview"),
        exact: true,
      }),
    })
    .filter({ visible: true });
  await form.locator('select[name="agency"]').selectOption("naui");
  await form.locator('select[name="certification"]').selectOption("level:open_water");
  await form.getByLabel(staff("divers.certifications.cardNumber")).fill(`NAUI-${stamp}`);
  await form
    .getByRole("button", { name: staff("divers.certifications.captureForReview"), exact: true })
    .click();
  const cards = await openDiverFileGroup(page, "Certification records");
  await expect(cards.getByRole("button", { name: "Check with NAUI" })).toBeVisible();
  return { name, cards };
}

test("a match offers the page's other cards, which land pending for a one-tap confirm", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await installFakeExtension(page);
  const { cards } = await newDiverWithPendingCard(page, "Ada");

  await cards.getByRole("button", { name: "Check with NAUI" }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "NAUI shows this certification. Marked certified." }),
  ).toBeVisible();
  const offer = cards.getByRole("group", { name: LEAD });
  await expect(offer.getByRole("checkbox", { name: "Enriched Air Nitrox Diver" })).toBeChecked();
  await expect(offer.getByRole("checkbox", { name: "Deep Diver" })).toBeChecked();

  // Only the nitrox card: Deep stays off the record.
  await offer.getByRole("checkbox", { name: "Deep Diver" }).uncheck();
  await offer
    .getByRole("button", { name: staff("divers.certifications.agencyCheck.listed.add") })
    .click();
  await expect(cards.getByText(ADDED)).toBeVisible();

  const nitrox = cards.getByRole("listitem").filter({ hasText: "NAUI · Nitrox" });
  await expect(nitrox.getByText("Listed on NAUI’s page.")).toBeVisible();
  await expect(nitrox.getByText(/Enriched Air Nitrox Diver · Deep Diver$/)).toBeVisible();
  await expect(cards.getByRole("listitem").filter({ hasText: "NAUI · Deep" })).toHaveCount(0);

  // The staffer's one tap certifies it, and the agency's words stay, still
  // saying where they came from.
  await nitrox.getByRole("button", { name: staff("divers.certifications.markCertified") }).click();
  await expect(
    nitrox.getByRole("button", { name: staff("divers.certifications.markCertified") }),
  ).toHaveCount(0);
  await expect(nitrox.getByText("Listed on NAUI’s page.")).toBeVisible();
  await expect(nitrox.getByText(/Enriched Air Nitrox Diver · Deep Diver$/)).toBeVisible();
});

test("Check all leaves each diver's offer under their row once the run has finished", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await installFakeExtension(page);
  const { name: newcomer } = await newDiverWithPendingCard(page, "Rory");
  const { name: other } = await newDiverWithPendingCard(page, "Robin");
  const trip = await findTripOnBoard(page, SHOP, DEPARTURE);
  await trip.click();
  await openTripTab(page, "Trip");
  await addReturningGuest(page, newcomer);
  await expect(await rosterRow(page, newcomer)).toBeVisible();
  await showAllGuests(page);
  await addReturningGuest(page, other);
  await expect(await rosterRow(page, other)).toBeVisible();
  await expect(await rosterRow(page, SEEDED_DIVER)).toBeVisible();

  await showAllGuests(page);

  await page.getByRole("button", { name: "Check all 2 cards with their agencies" }).click();

  await expect(page.getByText("Checked 2. Certified: 2.")).toBeVisible({ timeout: 20_000 });
  for (const diver of [other, newcomer]) {
    await expect((await rosterRow(page, diver)).getByRole("group", { name: LEAD })).toBeVisible();
  }

  const offer = (await rosterRow(page, newcomer)).getByRole("group", { name: LEAD });
  await offer
    .getByRole("button", { name: staff("divers.certifications.agencyCheck.listed.add") })
    .click();
  await expect((await rosterRow(page, newcomer)).getByText(ADDED)).toBeVisible();
  // The other diver's offer is theirs to take or leave.
  await expect((await rosterRow(page, other)).getByRole("group", { name: LEAD })).toBeVisible();
});
