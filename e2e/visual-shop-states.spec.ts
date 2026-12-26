/** Visual captures: shop-wide states on private shops (empty emergency reference, no nitrox, a logo, trust warnings). */

import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import {
  manifestRow,
  offlineCopySaved,
  openDeckDetails,
  openDeckPerson,
  openOnThisPhone,
} from "./deck-helpers";
import { deckReceipt } from "./deck-receipt";
import { factValue } from "./fact-values";
import { expect, makeActivitySafe, test } from "./fixtures";
import { seedFacts } from "./shop-facts";
import { openTripFromBoard, openTripTab } from "./trip-page-helpers";
import { FLOW_TIMEOUT_MS, SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard, SPANISH, staffCopy } from "./visual-harness";
import { settleOfflineShellWorker } from "./visual-offline-record";
import {
  expectOverviewMapSites,
  liveRosterConfirmation,
  REEF_TRIP,
  waitForSiteLibrary,
} from "./visual-scenes";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

/**
 * The empty emergency card, which the seeded shop never shows. A private shop
 * because clearing the reference is shop-wide configuration the reset does not
 * restore (ADR 20260815-per-test-private-shops).
 */
for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode — the unanswered emergency reference`, () => {
    // A pinned identity: `generateDemoShopIdentity` draws the name and owner email
    // at random, and masking them would hide what the capture covers.
    test.use({
      colorScheme: scheme,
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "harbour-lantern-dive-co",
    });

    /**
     * Only a minted shop has the units question unanswered; nulling it on the demo
     * would follow the worker, since the reset does not restore `shops` columns.
     */
    test(`the queue still asks an unanswered setup question (${scheme})`, async ({
      page,
      privateShop,
    }) => {
      // The question ranks in Today's "Needs you" list, which renders unfolded.
      await page.goto(`/shop/${privateShop.slug}`);
      await page.getByText(/picked for where you are/).waitFor();
      await capture(page, "today-units-unconfirmed", scheme);
    });

    /** Its own shop: `/api/test/reset` restores the schedule, not the dive-site library. */
    test(`a dive site's planning note renders true to the design (${scheme})`, async ({
      page,
      privateShop,
    }) => {
      await page.goto(`/shop/${privateShop.slug}/dive-sites`);
      await page.getByRole("heading", { level: 1, name: "Dive sites" }).waitFor();
      await page.getByRole("link", { name: "Molasses Reef", exact: true }).first().click();
      await page.getByRole("heading", { level: 1, name: "Molasses Reef" }).waitFor();
      await page
        .locator("details#briefing-planning")
        .filter({ visible: true })
        .locator("> summary")
        .click();
      await page
        .getByLabel(staff("diveSites.form.planningNoteLabel"))
        .fill("The entry silted up after the storm. Brief the swim-through before you go in.");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      // Wait for the save's redirect, not the typed text: reading the field back
      // passes instantly, and the `goto` below would tear down the action in flight.
      // `?notice=saved` is written only once the row is durably saved.
      await page.waitForURL(/[?&]notice=saved/);
      await page.goto(`/shop/${privateShop.slug}/dive-sites`);
      await page.getByText("The entry silted up after the storm").waitFor();
      await waitForSiteLibrary(page);
      await capture(page, "dive-site-planning-note", scheme, {
        beforeShot: () => expectOverviewMapSites(page, 8),
      });
    });

    /**
     * H-20261014-stale-roll-call-recipients: a shore address saves only with the
     * consent box. A shop of its own, because a saved address would follow the worker.
     */
    test(`the emergency reference refuses a shore address without consent (${scheme})`, async ({
      page,
      privateShop,
    }) => {
      test.setTimeout(FLOW_TIMEOUT_MS);
      await page.goto(`/shop/${privateShop.slug}/settings/emergency-reference`);
      await page.locator("#emergency-alerts summary").click();
      await page
        .getByLabel(staff("settings.main.emergency.shoreAlertEmailLabel"))
        .fill("shore@example.com");
      await page.getByRole("button", { name: staff("settings.main.emergency.submit") }).click();
      await page.getByText(staffCopy("settings.main.notice.shoreAlertConsentMissing")).waitFor();
      await capture(page, "settings-emergency-shore-consent-missing", scheme);
    });

    /**
     * The empty reference on both surfaces. One test: the clear is the expensive
     * half, and the offline snapshot must be primed after the clear lands.
     */
    test(`the manifest prompts for an emergency reference nobody filled in (${scheme})`, async ({
      page,
      privateShop,
    }) => {
      test.setTimeout(FLOW_TIMEOUT_MS);
      await page.goto(`/shop/${privateShop.slug}/settings/emergency-reference`);
      await page
        .getByRole("button", { name: staffCopy("settings.main.emergency.submit") })
        .waitFor();
      // A private shop may start with no contacts; clear only existing rows.
      const contactSummaries = page.locator(
        'details[id^="emergency-contact-"]:not(#emergency-contact-new) > summary',
      );
      const contactCount = await contactSummaries.count();
      for (let index = 0; index < contactCount; index += 1) {
        await contactSummaries.nth(index).click();
      }
      for (const id of ["emergency-response", "emergency-alerts"]) {
        const editor = page.locator(`#${id}`);
        if ((await editor.getAttribute("open")) === null) await editor.locator("summary").click();
      }
      const alertAddress = page.locator('input[name="shoreAlertEmail"]');
      const hadAlertAddress = (await alertAddress.inputValue()).trim().length > 0;
      const fields = page
        .locator(
          'input[name^="emergencyLabel-"], input[name^="emergencyPhone-"], ' +
            'input[name="emergencyVessel"], input[name="emergencyShoreContact"], ' +
            'input[name="shoreAlertEmail"]',
        )
        .filter({ visible: true });
      await expect(fields).not.toHaveCount(0);
      for (const field of await fields.all()) await field.fill("");
      await page
        .getByRole("checkbox", { name: staffCopy("settings.main.emergency.shoreAlertConsent") })
        .uncheck();
      await page.locator('textarea[name="emergencyPlan"]').fill("");
      await page.getByRole("button", { name: staff("settings.main.emergency.submit") }).click();
      // Observe the completed save before the empty-state assertions.
      await page
        .getByText(
          staffCopy(
            hadAlertAddress
              ? "settings.main.notice.shoreAlertCleared"
              : "settings.main.notice.emergencySaved",
          ),
        )
        .waitFor();

      await page.goto(`/shop/${privateShop.slug}/schedule/board`);
      await openTripFromBoard(page, REEF_TRIP);
      const emergencyTripId = new URL(page.url()).pathname.match(/\/trips\/([^/]+)/)?.[1];
      if (!emergencyTripId)
        throw new Error("The emergency reference capture must identify its trip");
      const confirmed = liveRosterConfirmation(page, {
        tripId: emergencyTripId,
        checkpoint: "departure",
      });
      await openTripTab(page, "Manifest");
      await openDeckDetails(page);
      // The line, not the heading: the capture is the state with nothing under it.
      await page.getByText("No emergency numbers recorded").waitFor();
      await confirmed;
      await capture(page, "manifest-emergency-empty", scheme, {
        beforeScreenshot: async () => {
          await expect(
            page.getByText(staffCopy("manifest.rosterUnconfirmed"), { exact: true }),
          ).toHaveCount(0);
        },
      });

      // Straight to the offline route: after three viewport resizes the manifest's
      // disclosure does not reopen reliably. `offlineCopySaved` waits on the freshness pill.
      await settleOfflineShellWorker(page);
      await offlineCopySaved(page);
      const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/?]+)/)?.[1];
      await page.goto(`/offline-manifest?trip=${tripId}`);
      await expect(page.getByRole("heading", { name: "Roll call", exact: true })).toBeVisible();
      await openDeckDetails(page);
      // The snapshot is primed in the background; if it predated the clear this
      // frame would photograph a populated card, and waiting on the text makes that loud.
      await page.getByText("No emergency numbers recorded").waitFor();
      await capture(page, "offline-manifest-emergency-empty", scheme);
    });

    /** A freshly minted shop sells no packages, so the empty page needs no setup. */
    test(`the public packages page with nothing on sale renders true to the design (${scheme})`, async ({
      page,
      privateShop,
    }) => {
      await page.goto(`/s/${privateShop.slug}/packages`);
      await page.getByRole("heading", { name: diver("packages.none") }).waitFor();
      await capture(page, "public-packages-empty", scheme);
    });

    test(`public package choices preserve shared and different terms (${scheme})`, async ({
      page,
      request,
      privateShop,
    }) => {
      // Without a card-taking shop the Buy form is a price list.
      await seedFacts(request, ["stripeAccount"], { slug: privateShop.slug });
      const promosPath = `/shop/${privateShop.slug}/promos`;
      const addPackage = async (
        name: string,
        dives: number,
        price: string,
        scope: "all" | "fun_dives",
        validUntil?: string,
      ) => {
        if (new URL(page.url()).pathname !== promosPath) {
          await page.goto(`${promosPath}#dive-packages`);
          await expect(page).toHaveURL(`${promosPath}#dive-packages`);
        }
        // Fill does not wait for an inert ancestor, so wait for the live session.
        await expect(page.locator("#main-content")).not.toHaveAttribute("inert");
        await expect(page.locator("[data-staff-session-lock]")).toHaveCount(0);
        const create = page.locator("#package-new");
        await expect(create.locator("summary")).toBeVisible();
        if ((await create.getAttribute("open")) === null) await create.locator("summary").click();
        await page.getByLabel(staff("settings.main.divePackages.nameLabel")).fill(name);
        await page
          .getByLabel(staff("settings.main.divePackages.diveCountLabel"))
          .fill(String(dives));
        await page.getByLabel("Price", { exact: true }).fill(price);
        await page
          .getByLabel(staff("settings.main.divePackages.scopeLabel"), { exact: true })
          .selectOption(scope);
        if (validUntil)
          await page.getByLabel("Usable through (optional)", { exact: true }).fill(validUntil);
        await page
          .getByRole("button", { name: staff("settings.main.divePackages.submit"), exact: true })
          .click();
        await expect(page.getByText(name, { exact: true })).toBeVisible();
        await expect(
          page.getByText(staff("settings.main.notice.packageSaved"), { exact: true }),
        ).toBeVisible();
      };
      await addPackage("Five-dive card", 5, "200", "fun_dives");
      await addPackage("Ten-dive card", 10, "375", "fun_dives");
      await page.goto(`/s/${privateShop.slug}/packages`);
      await expect(page.getByRole("radio")).toHaveCount(2);
      await expect(page.getByText(diver("packages.scopeFunDives"), { exact: false })).toHaveCount(
        1,
      );
      await expect(page.getByRole("group", { name: "Dive packages" })).toHaveAccessibleDescription(
        /One dive is one tank/,
      );
      await capture(page, "public-packages-shared-terms", scheme);

      await expect(page.locator("form[data-hydrated='true']")).toHaveCount(1);
      await page.getByRole("checkbox", { name: diver("packages.gift.toggle") }).check();
      await expect(page.getByLabel(diver("packages.gift.recipientEmail"))).toBeVisible();
      await capture(page, "public-packages-gift", scheme);

      await addPackage("Course-and-dive card", 6, "270", "all", "2026-12-31");
      await page.goto(`/s/${privateShop.slug}/packages`);
      await expect(page.getByRole("radio")).toHaveCount(3);
      await expect(page.getByText(diver("packages.scopeAll"), { exact: true })).toBeVisible();
      await expect(page.getByText(diver("packages.scopeFunDives"), { exact: true })).toHaveCount(2);
      await expect(page.getByText(/Use by Dec\s31,\s2026/)).toBeVisible();
      await expect(page.getByRole("group", { name: "Dive packages" })).toHaveAccessibleDescription(
        /One dive is one tank/,
      );
      await capture(page, "public-packages-mixed-scope", scheme);
    });

    /** Its own shop: a package is configuration the reset leaves standing. */
    test(`the public packages page renders true to the design (${scheme})`, async ({
      page,
      request,
      privateShop,
    }) => {
      await seedFacts(request, ["stripeAccount"], { slug: privateShop.slug });
      await page.goto(`/shop/${privateShop.slug}/promos#dive-packages`);
      // Fill does not wait for an inert ancestor: the live session must unlock first.
      await expect(page.locator("#main-content")).not.toHaveAttribute("inert");
      await expect(page.locator("[data-staff-session-lock]")).toHaveCount(0);
      await page.locator("#package-new summary").click();
      await page.getByLabel(staff("settings.main.divePackages.nameLabel")).fill("Ten-dive card");
      await page.getByLabel(staff("settings.main.divePackages.diveCountLabel")).fill("10");
      await page.getByLabel("Price").fill("450");
      await page.getByRole("button", { name: staff("settings.main.divePackages.submit") }).click();
      await expect(
        page.getByRole("list", { name: "Dive packages", exact: true }).getByRole("button", {
          name: "More for Ten-dive card",
          exact: true,
        }),
      ).toBeVisible();
      await page.goto(`/s/${privateShop.slug}/packages`);
      await page.getByRole("heading", { level: 1, name: "Dive packages" }).waitFor();
      await page.getByRole("button", { name: "Buy for $450" }).waitFor();
      await capture(page, "public-packages", scheme);
    });
  });
}

/**
 * With the catalog off and no live request, Total and Air collapse into one
 * tile; the reef charter has no seeded nitrox request. A shop of its own: a
 * `try/finally` revert on blue-mantis loses to the same timeout it guards
 * against (ADR 20260815-per-test-private-shops). Pinned identity as above.
 */
for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode — a shop that stops filling nitrox`, () => {
    test.use({
      colorScheme: scheme,
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "slack-tide-dive-charters",
    });

    test(`the prep page's tank tile collapses with nitrox off (${scheme})`, async ({
      page,
      privateShop,
    }) => {
      // The mint and live sign-in, one settings round trip, and board, trip, Prep.
      test.setTimeout(FLOW_TIMEOUT_MS);
      await page.goto(`/shop/${privateShop.slug}/settings/rentals`);
      await page.getByRole("checkbox", { name: "Nitrox fills" }).uncheck();
      await page.getByRole("button", { name: staff("settings.main.rentals.submit") }).click();
      await page.getByText(staff("settings.main.notice.rentalsSaved")).waitFor();

      await page.goto(`/shop/${privateShop.slug}/schedule/board`);
      await openTripFromBoard(page, REEF_TRIP);
      await openTripTab(page, "Prep");
      await page.getByRole("heading", { name: "Tanks" }).waitFor();
      await capture(page, "prep-no-nitrox", scheme);
    });
  });
}

/**
 * The profile row with a logo and cover photo. No seeded shop has a logo, and
 * giving Blue Mantis one would change every staff capture's header, so this
 * mints a shop in its brand plus a logo. Pinned identity as above.
 */
for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode — the shop profile with a logo on file`, () => {
    test.use({
      colorScheme: scheme,
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "reef-light-divers",
      privateShopBrand: true,
    });

    test(`the profile row's stored photos and pickers render true to the design (${scheme})`, async ({
      page,
      privateShop,
    }) => {
      await page.goto(`/shop/${privateShop.slug}/settings/profile`);
      await page.getByRole("button", { name: staff("settings.main.profile.submit") }).waitFor();
      // A mint that lost its brand fails here, rather than photographing an empty row.
      await page
        .getByRole("checkbox", { name: staff("settings.main.profile.removeLogo") })
        .waitFor();
      await page
        .getByRole("checkbox", { name: staff("settings.main.profile.removeHero") })
        .waitFor();
      await capture(page, "settings-profile", scheme);
    });
  });
}
// Operational trust warning states. Synthetic departures

// on a pinned private shop; every frame first proves its warning is visible.
for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode — operational trust warnings`, () => {
    test.use({
      colorScheme: scheme,
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "operational-trust-divers",
    });

    test(`offline total persons exceeds the certificate (${scheme})`, async ({
      page,
      request,
      context,
      privateShop,
    }) => {
      test.setTimeout(FLOW_TIMEOUT_MS);
      const state = factValue(
        await seedFacts(request, [{ name: "operationalTrust", state: "capacity" }], {
          slug: privateShop.slug,
        }),
        "operationalTrust",
      );
      await page.goto(`/shop/${privateShop.slug}/trips/${state.tripId}/manifest`);
      await offlineCopySaved(page);
      await settleOfflineShellWorker(page);
      await openOnThisPhone(page);
      await page
        .getByRole("link", { name: staff("trips.offlineManifestManager.openOfflineRollCall") })
        .click();
      await page.waitForURL(/offline-manifest/);
      await expect(
        page.getByRole("heading", { name: staff("manifest.deck.title"), exact: true }),
      ).toBeVisible();
      await context.setOffline(true);
      await openDeckPerson(page, state.crewName);
      await page
        .getByRole("button", {
          name: staffCopy("manifest.deck.record", { name: state.crewName }),
          exact: true,
        })
        .click();
      const receipt = page.locator("[data-deck-receipt]");
      await expect(deckReceipt(page, state.crewName)).toBeVisible();
      await expect(
        receipt.getByText(staffCopy("manifest.deck.pendingReceipt"), { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("status").filter({
          hasText: staffCopy("manifest.headCountOverTotalPersonsAboard", { aboard: 6, limit: 5 }),
        }),
      ).toBeVisible();
      await capture(page, "offline-manifest-total-persons", scheme);
      await context.setOffline(false);
    });

    test(`a junior's blocked team and ashore teammate warn visibly (${scheme})`, async ({
      page,
      request,
      privateShop,
    }) => {
      test.setTimeout(FLOW_TIMEOUT_MS);
      const state = factValue(
        await seedFacts(request, [{ name: "operationalTrust", state: "ashore" }], {
          slug: privateShop.slug,
        }),
        "operationalTrust",
      );
      await page.goto(`/shop/${privateShop.slug}/trips/${state.tripId}?phase=ready`);
      await expect(
        page.getByText(
          staffCopy("manifest.buddyTeamCaution", {
            reason: staffCopy("manifest.buddyPartyLeftReason.young_child"),
          }),
        ),
      ).toBeVisible();
      await expect(page.getByText(staffCopy("manifest.buddyTeamNotCleared"))).toBeVisible();
      await expect(
        page
          .getByRole("region", { name: staffCopy("manifest.buddyHeading") })
          .locator(":scope > details"),
      ).not.toHaveAttribute("open");
      await capture(page, "manifest-buddy-planning-warnings", scheme);
      const confirmed = liveRosterConfirmation(page, {
        tripId: state.tripId,
        checkpoint: "departure",
      });
      await page.goto(`/shop/${privateShop.slug}/trips/${state.tripId}/manifest`);
      await expect(
        (await manifestRow(page, "Bea Quill")).getByText(
          staffCopy("shared.buddyTeam.ashoreNamed", { name: "Ari" }),
          { exact: true },
        ),
      ).toBeVisible();
      await offlineCopySaved(page);
      await confirmed;
      await capture(page, "manifest-buddy-operational-warnings", scheme, {
        beforeScreenshot: async () => {
          await expect(
            page.getByText(staffCopy("manifest.rosterUnconfirmed"), { exact: true }),
          ).toHaveCount(0);
        },
      });
    });

    test(`an intro team's manual pairing caution is visible (${scheme})`, async ({
      page,
      request,
      privateShop,
    }) => {
      test.setTimeout(FLOW_TIMEOUT_MS);
      const state = factValue(
        await seedFacts(request, [{ name: "operationalTrust", state: "intro" }], {
          slug: privateShop.slug,
        }),
        "operationalTrust",
      );
      await page.goto(`/shop/${privateShop.slug}/trips/${state.tripId}?phase=ready`);
      await expect(
        page.getByText(
          staffCopy("manifest.buddyTeamCaution", {
            reason: staffCopy("manifest.buddyPartyLeftReason.intro_course"),
          }),
        ),
      ).toBeVisible();
      await expect(
        page
          .getByRole("region", { name: staffCopy("manifest.buddyHeading") })
          .locator(":scope > details"),
      ).not.toHaveAttribute("open");
      await capture(page, "manifest-buddy-intro-warning", scheme);
    });

    test(`a historic hull mismatch keeps its original papers (${scheme})`, async ({
      page,
      request,
      privateShop,
    }) => {
      test.setTimeout(FLOW_TIMEOUT_MS);
      const state = factValue(
        await seedFacts(request, [{ name: "operationalTrust", state: "historic" }], {
          slug: privateShop.slug,
        }),
        "operationalTrust",
      );
      await page.goto(`/shop/${privateShop.slug}/trips/${state.tripId}/log`);
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: staffCopy("incidentExport.boatChanged", { boatName: "Trust I" }) }),
      ).toBeVisible();
      await expect(page.getByText("TRUST1", { exact: true })).toBeVisible();
      await capture(page, "departure-log-historic-hull-warning", scheme);
    });

    test.describe("Spanish historical hull warning", () => {
      test(`a historic hull warning fits in Spanish (${scheme})`, async ({
        browser,
        context,
        request,
        privateShop,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const state = factValue(
          await seedFacts(request, [{ name: "operationalTrust", state: "historic" }], {
            slug: privateShop.slug,
          }),
          "operationalTrust",
        );
        // Carry the English sign-in session to a Spanish reader, including its
        // navigator.language, which capture() checks against the baseline.
        const spanishContext = await browser.newContext({
          baseURL: new URL(context.pages()[0].url()).origin,
          colorScheme: scheme,
          locale: SPANISH,
          storageState: await context.storageState(),
        });
        try {
          const page = makeActivitySafe(await spanishContext.newPage());
          await page.goto(`/shop/${privateShop.slug}/trips/${state.tripId}/log`);
          const spanish = staffTranslator(SPANISH);
          await expect(
            page
              .getByRole("status")
              .filter({ hasText: spanish("incidentExport.boatChanged", { boatName: "Trust I" }) }),
          ).toBeVisible();
          await capture(page, "departure-log-historic-hull-warning", scheme, { locale: SPANISH });
        } finally {
          await spanishContext.close();
        }
      });
    });
  });
}
