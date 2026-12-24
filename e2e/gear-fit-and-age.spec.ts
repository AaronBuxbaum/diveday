import type { Page } from "@playwright/test";
import { DEMO_SHOP_SLUG } from "../src/db/demo/demo-shop";
import { DEV_STAFF_LOGINS } from "../src/db/demo/dev-credentials";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import {
  acceptAgeAttestation,
  daysFromNow,
  e2eNow,
  openCantFillASize,
  signInAs,
  signOut,
} from "./helpers";
import { seedFacts } from "./shop-facts";
import {
  createTrip,
  openAddAGuest,
  openNewGuestForm,
  openTripAbout,
  tripPathByTitle,
} from "./trip-page-helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const fitChangeRestrictedCopy = staffTranslator("en-US")("divers.rentalFit.changeRestricted");
const notAuthorizedFitCopy = staffTranslator("en-US")("divers.notices.notAuthorizedFit");

const SHOP = DEMO_SHOP_SLUG;

/** The seeded diver the shop is out of a size for — flagged for staff fit. */
const DIVER_WITH_FIT = "Sam Whitfield";
/** A seeded diver with a rental fit on file and no flag raised. */
const DIVER_WITH_UNFLAGGED_FIT = "Priya Sharma";

async function goToDiver(page: Page, name: string) {
  await page.goto(`/shop/${SHOP}/divers?q=${encodeURIComponent(name)}`);
  // By role: the row's door is an empty stretched link named by `aria-label`, so
  // `hasText` cannot see it. `exact` because one name can sit inside another.
  const href = await page.getByRole("link", { name, exact: true }).first().getAttribute("href");
  if (!href) throw new Error(`no diver link for ${name}`);
  await page.goto(href);
}

/**
 * The three user-visible behaviours of ADR 20260724-gear-fit-fallback: H-20260724-initial-gear-policy-sizing's
 * "needs staff fit" fallback and its override gate, and H-20260724-certification-levels-agency-rules's fail-open
 * minimum-age gate.
 */
test.describe("staff", () => {
  signedInAsOwner();

  test("a flagged diver keeps their count but loses the size, and is named for a check-in fit", async ({
    page,
  }) => {
    // Read the card's href rather than clicking: the list streams in, and
    // page.url() after a click races that render.
    const tripPath = await tripPathByTitle(page, SHOP, "Two-Tank Reef — Molasses & French");
    await page.goto(`${tripPath}/prep`);

    const fitSection = page.getByRole("region", { name: staff("tripPrep.staffFitHeading") });
    await expect(fitSection).toBeVisible();
    await expect(fitSection).toContainText("No size 12 boots on the shelf");

    // No substitute size to pull: that is what the flag exists to prevent...
    await expect(page.getByRole("table")).not.toContainText("XL");
    // ...but the BCD line stays, because the count is what the packer loads from.
    await expect(page.getByRole("table")).toContainText(staff("tripPrep.fitAtCheckIn"));
  });

  /**
   * A dropped catalog item stays on the packing list and is marked: a silent drop
   * would hide a fit nobody can fill. Seeded through a fact, never into
   * blue-mantis, because the same line prints on the roll call and manifest.
   */
  test("a piece the shop no longer rents stays on the packing list and says so", async ({
    page,
    request,
  }) => {
    const seeded = await seedFacts(request, ["troublePanels", "droppedRental"]);
    const droppedRental = factValue(seeded, "droppedRental");

    const tripPath = await tripPathByTitle(page, SHOP, "Two-Tank Reef — Molasses & French");
    await page.goto(`${tripPath}/prep`);

    const byItem = page.getByRole("table");
    await expect(byItem).toContainText("Dive light");
    await expect(byItem).toContainText(staff("tripPrep.noLongerRented"));

    // Through the switch a packer would use rather than a typed `?group=`.
    await page.getByRole("link", { name: staff("tripPrep.groupByDiver") }).click();
    // The by-item grouping has no Diver column, so this waits for the new view.
    await page.getByRole("columnheader", { name: "Diver" }).waitFor();
    const june = page.getByRole("row").filter({ hasText: droppedRental.fullName });
    await expect(june).toContainText("Dive light");
    await expect(june).toContainText(staff("tripPrep.noLongerRented"));
  });

  test("an owner rewrites a diver's fit, flags them, and clears it when resolved", async ({
    page,
  }) => {
    await goToDiver(page, DIVER_WITH_FIT);

    // Seeded flagged; clear it to drive the full flag-resolve cycle from a known state.
    await page.getByRole("button", { name: /Fit resolved/ }).click();
    await expect(page.getByRole("status")).toContainText("packs from their stated sizes again");

    // Editing the stated fit is allowed for an owner (`overrideGearRequest`).
    await page
      .getByRole("region", { name: staff("divers.mergePreview.groups.gear") })
      .getByText("Edit", { exact: true })
      .click();
    await page.getByLabel(staff("divers.rentalFit.bcdSizeLabel")).fill("M");
    await page.getByRole("button", { name: diver("rental.saveFit") }).click();
    await expect(page.getByRole("status")).toContainText(staff("divers.notices.profileSaved"));

    // Flagging is a separate control, open to any staff member.
    await openCantFillASize(page);
    await page.getByLabel(staff("divers.rentalFit.whatsShortLabel")).fill("No M BCD today");
    await page.getByRole("button", { name: staff("divers.rentalFit.flagForStaffFit") }).click();
    await expect(page.getByRole("status")).toContainText(staff("divers.rentalFit.flaggedHeading"));
    // Scoped to the group: the raised flag is also a ledger row, so the note is on
    // the page twice by design.
    await expect(
      page
        .getByRole("region", { name: staff("divers.mergePreview.groups.gear") })
        .getByText("No M BCD today", {
          exact: true,
        }),
    ).toBeVisible();

    await page.getByRole("button", { name: /Fit resolved/ }).click();
    await expect(page.getByRole("status")).toContainText("packs from their stated sizes again");
  });
});

/**
 * Both layers of ADR 20260824-migrate-staff-auth-to-better-auth for the H-20260724-initial-gear-policy-sizing gate: what the deck crew's screen
 * offers, and what the server does when the screen is bypassed. The second is
 * the one that matters — hiding a button is not authorization.
 */
test.describe("deck crew", () => {
  signedInAs("captain");

  test("a captain may raise the fit flag but not rewrite sizes or clear it", async ({ page }) => {
    // Fit on file, no flag: sizes read-only, and a flag is an escalation, not an override.
    await goToDiver(page, DIVER_WITH_UNFLAGGED_FIT);
    await openCantFillASize(page);
    await expect(page.getByRole("button", { name: diver("rental.saveFit") })).toHaveCount(0);
    await expect(page.getByText(fitChangeRestrictedCopy)).toBeVisible();
    await expect(
      page.getByRole("button", { name: staff("divers.rentalFit.flagForStaffFit") }),
    ).toBeEnabled();

    // Clearing asserts "we can pack their stated size after all", a judgement the
    // captain doesn't get.
    await goToDiver(page, DIVER_WITH_FIT);
    // A standing flag opens its own group, so this one needs no tap.
    await expect(page.getByRole("button", { name: /Fit resolved/ })).toHaveCount(0);
    await expect(page.getByText("Clearing this is limited to")).toBeVisible();
  });

  test("the server refuses a captain's clear even when the button is bypassed", async ({
    page,
  }) => {
    await goToDiver(page, DIVER_WITH_FIT);
    const flaggedHeading = page.getByText(staff("divers.rentalFit.flaggedHeading"), {
      exact: true,
    });
    await expect(flaggedHeading).toBeVisible();

    // The form is still on the page, only its submit withheld. A direct submit
    // sends no `needed`, which is exactly what a clear looks like.
    const recordUrl = new URL(page.url());
    // Observe the refusal response: FlashParams strips the notice query before a
    // URL assertion can see it. Hydrated actions use x-action-redirect; a native POST uses Location.
    const [response] = await Promise.all([
      page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "POST" &&
          new URL(candidate.url()).origin === recordUrl.origin &&
          new URL(candidate.url()).pathname === recordUrl.pathname,
      ),
      page.evaluate(() => {
        const form = Array.from(document.querySelectorAll("form")).find((candidate) =>
          candidate.textContent?.includes("Flagged for hands-on fitting"),
        );
        if (!form) throw new Error("the needs-staff-fit form is not on the page");
        form.requestSubmit();
      }),
    ]);
    const headers = response.headers();
    const actionRedirect = headers["x-action-redirect"];
    expect(response.status()).toBe(actionRedirect ? 200 : 303);
    const redirect = actionRedirect?.replace(/;(?:push|replace)$/, "") ?? headers.location;
    expect(redirect).toBeTruthy();
    const target = new URL(redirect ?? "", response.url());
    expect(target.origin).toBe(recordUrl.origin);
    expect(target.pathname).toBe(recordUrl.pathname);
    expect(target.searchParams.get("notice")).toBe("not-authorized-fit");
    expect(target.searchParams.get("form")).toBe("fit");
    expect(target.hash).toBe("#gear");

    // The server refused an authorization boundary, so the nearby outcome is
    // assertive (`alert`), not an ambient confirmation (`status`).
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "Changing a diver’s stated rental fit is limited to" }),
    ).toContainText(notAuthorizedFitCopy);
    await expect(flaggedHeading).toBeVisible();
  });
});

test.describe("minimum age (H-20260724-certification-levels-agency-rules, fail open)", () => {
  signedInAsOwner();

  /** Shared setup, so each age-gate scenario gets its own budget instead of one combined test blowing 15s. */
  async function createAgeGateSession(page: Page, title: string) {
    // Open Water Diver states a minimum age of 10 in the seeded catalog.
    await createTrip(page, {
      shopSlug: SHOP,
      course: "Open Water Diver",
      title,
      date: daysFromNow(24),
      departsAt: "08:00",
      returnsAt: "17:00",
    });

    const tripPath = await tripPathByTitle(page, SHOP, title);
    await page.goto(tripPath);
    // The crew picker is controlled: a pick before hydration silently no-ops.
    await openTripAbout(page);
    await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel(staff("trips.crew.assignLabel")).selectOption({ label: "Marcus Webb" });
    await expect(page.getByRole("button", { name: "Unassign Marcus Webb" })).toBeVisible();
    return tripPath;
  }

  test("admits a diver with no date of birth on file (fail open)", async ({ page }) => {
    test.setTimeout(30_000);
    const stamp = e2eNow().getTime();
    const tripPath = await createAgeGateSession(page, `Age gate session ${stamp}`);

    // Fail open: a walk-in has no date on file and books exactly as before.
    await page.goto(`${tripPath}`);
    await openNewGuestForm(page);
    await page.getByLabel("Full name").fill(`Ageless Diver ${stamp}`);
    await page.getByLabel("Email").fill(`ageless-${stamp}@example.com`);
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.pathname === tripPath &&
          url.searchParams.get("notice")?.startsWith("diver-added") === true,
      ),
      page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click(),
    ]);
    await expect(page.locator("#roster").filter({ visible: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Ageless Diver ${stamp}`, exact: true, expanded: true }),
    ).toBeVisible();
  });

  test("refuses a diver once a date of birth on file makes them under age", async ({ page }) => {
    // Two flows in one test (a diver's create-and-edit, then a booking attempt under
    // a trip lock); setup alone measured ~13s locally.
    test.setTimeout(30_000);
    const stamp = e2eNow().getTime();
    const tripPath = await createAgeGateSession(page, `Age gate session ${stamp}`);

    // A diver who *does* have a date on file, aged 8 on the course date.
    await page.goto(`/shop/${SHOP}/divers`);
    await page
      .getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") })
      .fill(`Young Diver ${stamp}`);
    await page.getByRole("button", { name: "Add diver", exact: true }).click();
    await expect(page).toHaveURL(/\/divers\/[0-9a-f-]+(\?edit=1)?$/);

    // The details form opens expanded after adding a diver, so the date field is reachable.
    await page.getByLabel(staff("divers.header.dateOfBirthLabel")).fill(daysFromNow(-365 * 8));
    await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
    await expect(page.getByRole("status")).toContainText(staff("divers.notices.personSaved"));

    await page.goto(`${tripPath}`);
    // Scoped: the picker is one of several boxes on this page.
    const search = await openAddAGuest(page);
    const addDiver = page.locator("#add-a-booking");
    await search.fill(`Young Diver ${stamp}`);
    await search.press("Enter");
    const addYoungDiverButton = addDiver.getByRole("button", {
      name: `Add Young Diver ${stamp} to the trip`,
    });
    await addYoungDiverButton.click();
    // The refusal's redirect replaces this section, so the button's disappearance
    // says the submit landed; reading earlier races it.
    await expect(addYoungDiverButton).toHaveCount(0);
    // Not the flash text: FlashParams strips it and prefetched links race a
    // refresh. The durable fact is that the refused diver is not on the roster.
    await expect(page.locator("[data-phase-panel]")).toBeVisible();
    await expect(page.getByText(`Young Diver ${stamp}`)).toHaveCount(0);
  });

  test("names the real reason on the diver's own checklist once a date on file makes them under age (H-20260724-minimum-age-gate-fail)", async ({
    page,
  }) => {
    // One journey across two actors: the public booking must precede the DOB so
    // readiness proves it catches a diver of unknown age at booking time.
    test.setTimeout(30_000);
    const stamp = e2eNow().getTime();
    // Staff step aside: `bookSpot`'s actor comes from the session, not the URL.
    await page.goto(`/shop/${SHOP}/divers`);
    await signOut(page);

    // The public form never refuses on age; with no date on file it books like any walk-in.
    const diverName = `Late Bloomer ${stamp}`;
    await page.goto(`/s/${SHOP}/courses/open-water-diver`);
    await page
      .getByRole("link", { name: diver("course.enrollOnThisDate") })
      .last()
      .click();
    // Controlled form: a fill before hydration is silently lost.
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByRole("textbox", { name: "Name" }).fill(diverName);
    await page.getByRole("textbox", { name: "Email" }).fill(`late-bloomer-${stamp}@example.com`);
    await acceptAgeAttestation(page);
    await page.getByRole("button", { name: "Enroll", exact: true }).click();
    await expect(
      page.getByRole("heading", {
        name: new RegExp(`You’ve got a seat, ${diverName.split(" ")[0]}`),
      }),
    ).toBeVisible();

    await expect(page).toHaveURL(/\/ready\//);
    const readyUrl = page.url();
    // Fails open with no date on file: nothing age-related shown yet.
    await expect(page.getByText(/minimum age/)).toHaveCount(0);

    // A DOB recorded after the booking: a booking-time-only gate would be inert here.
    await signInAs(page, DEV_STAFF_LOGINS.owner);
    await goToDiver(page, diverName);
    await page.getByText(staff("divers.details.label"), { exact: true }).click();
    await page.getByLabel(staff("divers.header.dateOfBirthLabel")).fill(daysFromNow(-365 * 8));
    await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
    await expect(page.getByRole("status")).toContainText(staff("divers.notices.personSaved"));

    // Same link: no identity mismatch in play, so the checklist names the real reason.
    await page.goto(readyUrl);
    // Exact copy is pinned in readiness-summary.test.ts; this confirms the flow reaches it.
    await expect(page.getByText(/minimum age that the date of birth on file/)).toBeVisible();
  });
});

/** `?group=` keeps the grouping linkable rather than a client toggle a reload loses. */
test.describe("the prep list's two groupings", () => {
  signedInAsOwner();

  test("flips between the rack and the roster, and keeps the choice in the URL", async ({
    page,
  }) => {
    const tripPath = await tripPathByTitle(page, SHOP, "Two-Tank Reef — Molasses & French");
    await page.goto(`${tripPath}/prep`);
    const kit = page.getByRole("region", { name: staff("tripPrep.rentalKitHeading") });
    // No `?group=`: the rack, which is what the departure packet prints.
    await expect(
      kit.getByRole("columnheader", { name: staff("tripPrep.itemColumn") }),
    ).toBeVisible();

    await kit.getByRole("link", { name: staff("tripPrep.groupByDiver") }).click();
    await expect(page).toHaveURL(/[?&]group=diver$/);
    await expect(kit.getByRole("columnheader", { name: "Diver" })).toBeVisible();
    await expect(
      kit.getByRole("columnheader", { name: staff("tripPrep.kitColumn") }),
    ).toBeVisible();
    await expect(kit).toContainText(staff("tripPrep.fitAtCheckIn"));
    await expect(kit).not.toContainText("XL");
    // Only this grouping can show a diver with nothing to pull. Ines brings her
    // own (`src/db/seed/rental-fit.ts`).
    const ines = kit.getByRole("row").filter({ hasText: "Ines Costa" });
    await expect(ines).toContainText(staff("shared.rentalFit.ownKit"));
    await expect(ines).not.toContainText("not asked");
    // A raw locator needs its own visibility filter (the fixture only patches `getBy*`).
    await expect(
      kit.locator('a[href*="/divers/"]').filter({ visible: true }).first(),
    ).toBeVisible();

    await page.reload();
    await expect(kit.getByRole("columnheader", { name: "Diver" })).toBeVisible();

    await kit.getByRole("link", { name: staff("tripPrep.groupByItem") }).click();
    await expect(page).toHaveURL(/[?&]group=item$/);
    await expect(
      kit.getByRole("columnheader", { name: staff("tripPrep.itemColumn") }),
    ).toBeVisible();
  });

  test("reads an unrecognized grouping as the rack rather than rendering nothing", async ({
    page,
  }) => {
    const tripPath = await tripPathByTitle(page, SHOP, "Two-Tank Reef — Molasses & French");
    await page.goto(`${tripPath}/prep?group=whatever`);
    const kit = page.getByRole("region", { name: staff("tripPrep.rentalKitHeading") });
    await expect(
      kit.getByRole("columnheader", { name: staff("tripPrep.itemColumn") }),
    ).toBeVisible();
  });
});

/** Below `sm` the comma-joined names column would crush the count, so the table gives way to cards. */
test.describe("the prep list on a phone", () => {
  signedInAsOwner();
  test.use({ viewport: { width: 390, height: 844 } });

  test("stacks the packing lines into cards instead of a four-column table", async ({ page }) => {
    const tripPath = await tripPathByTitle(page, SHOP, "Two-Tank Reef — Molasses & French");
    await page.goto(`${tripPath}/prep`);
    await expect(page.getByRole("heading", { name: staff("tripPrep.tanksHeading") })).toBeVisible();

    await expect(page.getByRole("table")).toBeHidden();

    const kit = page.getByRole("region", { name: staff("tripPrep.rentalKitHeading") });
    const bcdCard = kit.getByRole("listitem").filter({ hasText: "BCD" }).first();
    await expect(bcdCard).toBeVisible();
    // The count the packer loads from must never be truncated.
    const [piece, forWhom, count] = [0, 1, 2].map((cell) =>
      bcdCard.locator(":scope > p").nth(cell),
    );
    await expect(piece).toHaveText(/^BCD (XS|S|M|L)$/);
    await expect(bcdCard.locator("[data-size-missing]")).toHaveCount(0);
    await expect(forWhom).not.toBeEmpty();
    await expect(forWhom).toBeVisible();
    await expect(count).toHaveText(/^Qty \d+$/);

    await expect(kit).toContainText(staff("tripPrep.fitAtCheckIn"));
    await expect(kit).not.toContainText("XL");
  });
});
