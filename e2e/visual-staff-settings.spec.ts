import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { MIN_EXTENSION_VERSION } from "../src/lib/certifications/cert-check-extension";
import { openDeckDetails } from "./deck-helpers";
import { factValue } from "./fact-values";
/** Visual captures: settings, orders, data export and import, and the team. */
import { expect, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, openSettingsRail, openSettingsRow } from "./helpers";
import { E2E_FROZEN_CLOCK } from "./servers";
import { seedFacts } from "./shop-facts";
import { createTrip, openTripTab, tripPathByTitle } from "./trip-page-helpers";
import { FLOW_TIMEOUT_MS, SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard, staffCopy } from "./visual-harness";
import { liveRosterConfirmation, openDisputeSheet, openReefTrip } from "./visual-scenes";
import { logPackingCounts, logSettingsRail } from "./visual-state-diagnostics";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    // The packing view owns a clean tenant; retained erasure duties are `settings-data-unfinished`'s.
    test.describe("private packing", () => {
      test.use({ privateShopSlug: `settings-packing-visual-${scheme}` });
      test(`shop settings render true to the design (${scheme})`, async ({ page, privateShop }) => {
        await page.goto(`/shop/${privateShop.slug}/settings`);
        await openSettingsRow(page, "Trip packing checklist");
        const assertPacking = async () => {
          await expect(page.locator('textarea[name="packingList"]')).toBeVisible();
          await expect(
            page.getByRole("region", {
              name: staffCopy("settings.main.dataJobs.processorErasures.sectionLabel"),
              exact: true,
            }),
          ).toHaveCount(0);
          await expect(
            page.getByRole("region", {
              name: staffCopy("settings.main.dataJobs.mediaDeletions.sectionLabel"),
              exact: true,
            }),
          ).toHaveCount(0);
          const connections = page
            .locator('[data-settings-group="data"] h3')
            .filter({ hasText: staffCopy("settings.main.connections.heading") });
          await expect(connections).toHaveCount(1);
          await expect(connections).toBeHidden();
        };
        await assertPacking();
        await capture(page, "settings-packing-checklist", scheme, {
          beforeScreenshot: async () => {
            await logPackingCounts(page);
            await assertPacking();
          },
        });
      });
    });

    test.describe("private trip defaults", () => {
      test.use({ privateShopSlug: `trip-defaults-visual-${scheme}` });
      test(`trip defaults appear on a new trip (${scheme})`, async ({ page, privateShop }) => {
        await page.goto(`/shop/${privateShop.slug}/settings/trip-defaults`);
        await page.locator('input[name="deposit"]').fill("50");
        await page.locator('input[name="minimum"]').fill("3");
        await page.locator('input[name="snorkeler"]').fill("0");
        await page.getByRole("button", { name: "Save" }).click();
        await expect(page.getByText(staff("settings.tripDefaults.saved"))).toBeVisible();
        await createTrip(page, {
          shopSlug: privateShop.slug,
          title: "Default reef",
          date: daysFromNow(5),
          departsAt: "08:00",
          returnsAt: "12:00",
          capacity: 10,
          price: 120,
        });
        const path = await tripPathByTitle(page, privateShop.slug, "Default reef", { daysOut: 5 });
        await page.goto(`${path}?view=edit`);
        await expect(page.getByText(/Shop default/).first()).toBeVisible();
        await capture(page, "trip-edit-shop-defaults", scheme);
      });
    });

    test.describe("staff", () => {
      signedInAsOwner();

      test(`the teen buddy policy renders (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings");
        await openSettingsRow(page, staffCopy("settings.main.juniorBuddy.heading"));
        await expect(page.getByLabel(staffCopy("settings.main.juniorBuddy.label"))).toHaveValue(
          "optional",
        );
        await capture(page, "settings-teen-buddy-policy", scheme);
      });

      test(`the settings section picker overlays its pane (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings");
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: staff("settings.main.eyebrow"),
            exact: true,
          }),
        ).toBeVisible();
        await capture(page, "settings-sections-menu", scheme, {
          beforeShot: async () => {
            const rail = await openSettingsRail(page);
            await expect(rail.locator("[data-settings-rail-scroller]")).toBeVisible();
          },
        });
      });

      /** What the shop rents and charges: a tick and a price box per piece, the terms and service interval, one save. */
      test(`the rentals page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/rentals");
        await page
          .getByRole("heading", { level: 1, name: staff("settings.main.rentals.heading") })
          .waitFor();
        await page.getByRole("button", { name: staff("settings.main.rentals.submit") }).waitFor();
        await capture(page, "settings-rentals", scheme);
      });

      /**
       * The address card, open (ADR 20260811-address-is-one-search-box). The fleet has no `PLACES_AWS_*`
       * credentials, so this is the unconfigured state every self-hosted instance sees.
       */
      test(`the shop address card renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings");
        await openSettingsRow(page, "Shop address");
        await page.getByRole("button", { name: staff("settings.main.address.remove") }).waitFor();
        await capture(page, "settings-address", scheme);
      });

      /** The shop's fleet, with the delete confirm that names how many departures a hull has carried. */
      test(`the boats page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/boats");
        await page.getByRole("heading", { level: 1, name: staff("boats.heading") }).waitFor();
        const boat = page.locator('details[id^="boat-"]:not(#boat-new)').first();
        await boat.locator("summary").waitFor();
        await capture(page, "settings-boats", scheme);
        await boat.locator("summary").click();
        await boat.getByLabel(staffCopy("boats.nameLabel")).waitFor();
        await capture(page, "settings-boats-edit", scheme);
        await boat.locator("summary").click();
        await page.locator("#boat-new summary").click();
        await page.getByRole("button", { name: staff("boats.addBoat"), exact: true }).waitFor();
        await capture(page, "settings-boats-add", scheme);
      });

      /** The shop's trip tags (ADR 20260904-reef-all-the-way-down), which divers filter the schedule by. */
      test(`the trip-tags page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/trip-tags");
        await page.getByRole("heading", { level: 1, name: staff("lenses.heading") }).waitFor();
        await capture(page, "settings-trip-tags", scheme);
        const tag = page.locator('details[id^="tag-"]:not(#tag-new)').first();
        await tag.locator("summary").click();
        await tag.getByLabel(staffCopy("lenses.nameLabel")).waitFor();
        await capture(page, "settings-trip-tags-edit", scheme);
        await tag.locator("summary").click();
        await page.locator("#tag-new summary").click();
        await page.locator("#tag-new").getByLabel(staffCopy("lenses.nameLabel")).waitFor();
        await capture(page, "settings-trip-tags-add", scheme);
      });

      test(`the trip defaults page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/trip-defaults");
        await page
          .getByRole("heading", { level: 1, name: staff("settings.tripDefaults.heading") })
          .waitFor();
        await page.locator('input[name="deposit"]').fill("50");
        await page.locator('input[name="minimum"]').fill("3");
        await page.locator('input[name="snorkeler"]').fill("0");
        await capture(page, "settings-trip-defaults", scheme);
      });

      /**
       * The dock-day rhythm, open (ADR 20260812-configurable-dock-day-rhythm). The preview strip is the same
       * arithmetic the diver's booking page renders, so a model change that stops matching shows here.
       */
      test(`the dock-day rhythm card renders true to the design (${scheme})`, async ({ page }) => {
        // A page of its own since #1854.
        await page.goto("/shop/blue-mantis/settings/dock-day");
        await page
          .getByRole("heading", { level: 1, name: staff("settings.main.dockCall.heading") })
          .waitFor();
        await page.getByLabel("Surface interval between dives").waitFor();
        await capture(page, "settings-dock-day-rhythm", scheme);
      });

      /** The emergency reference at rest, then with its contact, plan and shore-alert editors open. */
      test(`the emergency reference card renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // A page of its own since #1854.
        await page.goto("/shop/blue-mantis/settings/emergency-reference");
        await page
          .getByRole("heading", { level: 1, name: staff("settings.main.emergency.heading") })
          .waitFor();
        await page.getByRole("button", { name: staff("settings.main.emergency.submit") }).waitFor();
        await capture(page, "settings-emergency", scheme);
        const contact = page
          .locator('details[id^="emergency-contact-"]:not(#emergency-contact-new)')
          .first();
        await contact.locator("summary").click();
        await page.locator("#emergency-response summary").click();
        await page.locator("#emergency-alerts summary").click();
        await page.getByText(staffCopy("settings.main.emergency.shoreAlertDemo")).waitFor();
        await capture(page, "settings-emergency-edit", scheme);
        await contact.locator("summary").click();
        await page.locator("#emergency-response summary").click();
        await page.locator("#emergency-alerts summary").click();
        await page.locator("#emergency-contact-new summary").click();
        // Name a toggle that did not take (or was undone by a re-render) here, not as a hidden input 15 s on (#3750).
        await expect(page.locator("#emergency-contact-new")).toHaveJSProperty("open", true);
        await page.locator('#emergency-contact-new input[name^="emergencyLabel-"]').waitFor();
        await capture(page, "settings-emergency-add", scheme);
      });

      /**
       * **The Card checks row** (H-20261008-cert-check-extension), the extension stood in for at the page's
       * one seam: current version, every sample passing but NAUI's, and a signed-in PADI tab.
       */
      test(`the cert-check extension's try-it disclosure renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // Extension handshake, then one run of the steps.
        test.setTimeout(FLOW_TIMEOUT_MS);
        await page.addInitScript((version) => {
          Object.defineProperty(navigator, "userAgent", {
            get: () => "Chromium (visual capture)",
          });
          const announce = () => {
            document.documentElement.setAttribute("data-diveday-cert-check", version);
            window.dispatchEvent(new Event("diveday-cert-check-ready"));
          };
          if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", announce);
          } else {
            announce();
          }
          window.addEventListener("message", (event) => {
            const data = event.data;
            if (data?.source !== "diveday-page") return;
            const answers: Record<string, object> = {
              hello: {
                ok: true,
                version,
                agencies: ["ssi", "naui", "sdi", "tdi", "gue", "cmas", "padi"],
                elearning: ["padi"],
                blocked: [],
              },
              "dry-run": {
                ok: true,
                filled: data.query?.agency !== "naui",
                typed: data.query?.agency !== "naui",
                submitted: data.query?.agency !== "naui",
                hostAccess: true,
                missing: data.query?.agency === "naui" ? ["birthDate"] : [],
              },
              "padi-session": { ok: true, padi: "signed_in" },
            };
            const answer = answers[data.type];
            if (!answer) return;
            window.postMessage(
              {
                source: "diveday-cert-check",
                type: "agency-check-result",
                requestId: data.requestId,
                ...answer,
              },
              window.location.origin,
            );
          });
        }, MIN_EXTENSION_VERSION);
        await page.goto("/shop/blue-mantis/settings");
        await openSettingsRow(page, "Card checks");
        await page.getByText(/^Ready for .* · PADI: /).waitFor();
        await page.getByText(staff("settings.main.certCheck.details"), { exact: true }).click();
        await page.getByRole("button", { name: staff("settings.certChecks.run") }).click();
        await page.getByText(staff("settings.certChecks.signedIn"), { exact: true }).waitFor();
        await page.getByRole("button", { name: staff("settings.certChecks.send") }).waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "settings-cert-checks", scheme);
      });

      /** The shop's prepaid dive packages; the seeded shop sells none, so the empty state and add form. */
      test(`the dive-packages page renders true to the design (${scheme})`, async ({ page }) => {
        // Dive packages are a section of Promos (A26).
        await page.goto("/shop/blue-mantis/promos#dive-packages");
        await page.getByRole("heading", { level: 2, name: "Dive packages" }).waitFor();
        await page.locator("#package-new summary").waitFor();
        await capture(page, "settings-dive-packages", scheme);
        await page.locator("#package-new summary").click();
        await page
          .getByRole("button", { name: staff("settings.main.divePackages.submit"), exact: true })
          .waitFor();
        await capture(page, "settings-dive-packages-add", scheme);
      });

      /**
       * The Features page: every on/off switch a shop owns, once. Saves nothing, so the shared shop's flags
       * stay as found; `e2e/tax.spec.ts` drives the tax switch on a shop of its own.
       */
      test(`the features page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/features");
        await page
          .getByRole("heading", { level: 1, name: staff("settings.main.groups.features") })
          .waitFor();
        await page.getByRole("button", { name: "Save" }).waitFor();
        await capture(page, "settings-features", scheme);
      });

      // WhatsApp Business (ADR 20260802-whatsapp-embedded-signup): no META_* credentials, so the coming-soon
      // state every shop sees today.
      test(`WhatsApp settings render true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/whatsapp");
        await page
          .getByRole("heading", { name: staff("whatsapp.status.notConnectedHeading") })
          .waitFor();
        await capture(page, "settings-whatsapp", scheme);
      });

      // Every message a diver gets, from sample facts (notifications-15).
      test(`diver messages render true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/diver-messages");
        await page
          .getByRole("heading", { level: 1, name: staff("settings.main.diverMessages.heading") })
          .waitFor();
        await capture(page, "settings-diver-messages", scheme);
      });

      // Provider OAuth secrets are not configured, so each provider reads as one muted line with no control.
      test(`integrations settings render true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/integrations");
        await page
          .getByRole("heading", { level: 1, name: staff("settings.data.integrations") })
          .waitFor();
        await capture(page, "settings-integrations", scheme);
      });

      /**
       * The orders surfaces, the densest money screens. Each row renders its own stored currency, not the
       * shop's current setting: a settled amount is never re-denominated (ADR 20260731-shop-currency).
       */
      test(`the orders list renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/orders");
        await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
        // A ledger row, not just the heading: the ledger streams in.
        await page.locator('ul[aria-labelledby^="orders-day-"] > li').first().waitFor();
        await capture(page, "orders", scheme);
      });

      /**
       * The same page on the shop's worst day: an unconfirmed Stripe call, and divers owed money for a
       * cancelled departure. Warning-toned panels that render only when something went wrong, from a
       * test-only fact: a demo permanently shouting about payments is a worse demo.
       */
      test(`the orders list renders its unfinished money (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "owedRefund"]);
        await page.goto("/shop/blue-mantis/orders");
        await page
          .getByRole("region", { name: staff("orders.index.paymentOps.sectionLabel") })
          .waitFor();
        await page
          .getByRole("region", { name: staff("orders.index.owedRefunds.sectionLabel") })
          .waitFor();
        await page
          .getByRole("region", { name: staff("orders.index.paidAfterClose.sectionLabel") })
          .waitFor();
        await page
          .getByRole("region", { name: staff("orders.index.failedRefunds.sectionLabel") })
          .waitFor();
        await capture(page, "orders-unconfirmed-and-owed", scheme);
      });

      /**
       * The one order that has given money back and still holds some: `partly_refunded`, its badge tone and
       * the refund amount field. Reached by the index's `?status=` filter, since the seeded id changes;
       * that narrows which order, never the page.
       */
      test(`a part-refunded order renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/orders?status=partly_refunded");
        await page
          .locator('ul[aria-labelledby^="orders-day-"] > li a[href*="/orders/"]')
          .filter({ visible: true })
          .first()
          .click();
        // "Diver record", for the reason given below.
        await page.getByRole("link", { name: staff("orders.detail.diverRecord") }).waitFor();
        // The refund control is the subject, so wait for it.
        await page.getByRole("button", { name: staff("orders.detail.refundPayment") }).waitFor();
        await capture(page, "order-detail-partly-refunded", scheme);
      });

      // One order in full: the total and the per-line amounts.
      test(`an order's detail renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/orders");
        const ledgerRow = page.locator('ul[aria-labelledby^="orders-day-"] > li');
        await ledgerRow.filter({ visible: true }).first().waitFor();
        await ledgerRow.locator('a[href*="/orders/"]').filter({ visible: true }).first().click();
        // Not "Money": the index just left wears it as its `<h1>`, so the wait would resolve on the old page.
        // "Diver record" exists only on the detail page.
        await page.getByRole("link", { name: staff("orders.detail.diverRecord") }).waitFor();
        await capture(page, "order-detail", scheme);
      });

      // An open demo order: Record payment offers cash and the card machine; Refresh and Void stay disabled.
      test(`an open demo order's Record payment renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/orders?status=open&range=all");
        const ledgerRow = page.locator('ul[aria-labelledby^="orders-day-"] > li');
        await ledgerRow.filter({ visible: true }).first().waitFor();
        await ledgerRow.locator('a[href*="/orders/"]').filter({ visible: true }).first().click();
        await page.getByRole("button", { name: "Card machine", exact: true }).waitFor();
        await capture(page, "order-detail-open-demo", scheme);
      });

      // **The dispute sheet on screen**, reached from the order's own "Dispute sheet" door.
      test(`a seat's dispute sheet renders true to the design (${scheme})`, async ({ page }) => {
        await openDisputeSheet(page);
        await capture(page, "order-dispute-sheet", scheme);
      });

      // A deposit names its departure and what the seat still owes.
      test(`a deposit order's detail names its departure (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/orders?q=Trip+deposit");
        const ledgerRow = page.locator('ul[aria-labelledby^="orders-day-"] > li');
        await ledgerRow.filter({ visible: true }).first().waitFor();
        await ledgerRow.locator('a[href*="/orders/"]').filter({ visible: true }).first().click();
        await page.getByRole("link", { name: staff("orders.index.openFilteredTrip") }).waitFor();
        await capture(page, "order-detail-deposit", scheme);
      });

      /**
       * The one data-out surface (ADR 20260806-one-data-out-surface): the bundle to download now, and the
       * weekly copy in storage the shop owns. The seed ships six weekly deliveries and one failed week.
       */
      test(`the data-export page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/export");
        await page.getByRole("heading", { level: 1, name: "Export" }).waitFor();
        // The crew sheet (N-43) is the second thing that leaves this page.
        await page.getByRole("heading", { name: staff("settings.crewSheet.heading") }).waitFor();
        await capture(page, "settings-export", scheme);
      });

      // The Backups page: the destination and the delivery history.
      test(`the backups tab renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/backups");
        await page.getByRole("heading", { level: 1, name: "Backups" }).waitFor();
        await page.getByRole("heading", { name: staff("backup.history.heading") }).waitFor();
        // The history rows: a capture on the heading alone banks an empty table.
        await page.getByRole("cell", { name: "Failed" }).waitFor();
        await capture(page, "settings-backups", scheme);
      });

      // The shop's activity log, with its four filters above the first page of lines.
      test(`the activity log renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/activity");
        await page.getByRole("heading", { level: 1, name: "Activity" }).waitFor();
        // The lines: a capture on the heading alone banks the skeleton.
        await page.getByTestId("shop-activity").getByRole("listitem").first().waitFor();
        await capture(page, "settings-activity", scheme);
      });

      // The import surface: the honesty table, before any file is chosen.
      test(`the data-import page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/import");
        await page
          .getByText(staff("settings.import.comesAcross.heading"), { exact: true })
          .waitFor();
        await capture(page, "settings-import", scheme);
      });

      // A bookings export with seats sold for after today: the preview counts and lists them. The frozen
      // clock keeps "today" fixed.
      test(`the import preview lists bookings after today (${scheme})`, async ({ page }) => {
        await page.clock.install({ time: E2E_FROZEN_CLOCK });
        await page.goto("/shop/blue-mantis/settings/import?from=fareharbor");
        await page
          .locator('input[type="file"][data-hydrated="true"]')
          .filter({ visible: true })
          .waitFor({ state: "attached" });
        await page.setInputFiles('input[type="file"]', {
          name: "bookings.csv",
          mimeType: "text/csv",
          buffer: Buffer.from(
            [
              "Customer Name,Email,Booking Date,Tour Name,Booking Status,Total,Booking ID",
              "Hana Kobayashi,hana.k@example.com,2026-06-12,Two-tank Molasses Reef,Completed,$165.00,FH-1",
              "Hana Kobayashi,hana.k@example.com,2026-08-14,Night dive Benwood,Booked,$95.00,FH-2",
              "Sam Reed,sam.r@example.com,2026-08-29,Discover Scuba,Booked,$120.00,FH-3",
              "Ada Brooks,ada.b@example.com,2026-09-05,Two-tank Molasses Reef,Booked,$165.00,FH-4",
            ].join("\n"),
            "utf-8",
          ),
        });
        await page.getByRole("list", { name: /bookings are after today/ }).waitFor();
        await capture(page, "settings-import-bookings-after-today", scheme);
      });

      // Import's "Gear history" tab: the gear CSV importer.
      test(`the gear-history import tab renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/settings/import?what=gear");
        await page.getByRole("link", { name: staff("gear.import.downloadTemplate") }).waitFor();
        await page.locator('input[type="file"]').setInputFiles({
          name: "gear.csv",
          mimeType: "text/csv",
          buffer: Buffer.from("Tag,serviced_on\nPREVIEW-TANK,2026-01-01\nBROKEN,no-date"),
        });
        await page.getByLabel("1. Tag", { exact: true }).selectOption("gear_label");
        await page
          .getByRole("button", { name: staffTranslator("en-US")("gear.import.existing.review") })
          .click();
        await page
          .getByRole("link", { name: staffTranslator("en-US")("gear.import.existing.correction") })
          .waitFor();
        await capture(page, "settings-gear-import", scheme);
      });

      // Reading a `dive_sites.csv` back into the library.
      test(`the dive-site import tab renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/import?what=dive-sites");
        await page
          .getByRole("button", { name: staffTranslator("en-US")("gear.import.existing.review") })
          .waitFor();
        await page.locator('input[type="file"]').setInputFiles({
          name: "sites.csv",
          mimeType: "text/csv",
          buffer: Buffer.from(
            "name,description\nPreview Reef,A long description for a desktop and mobile mapping preview",
          ),
        });
        await page.getByRole("heading", { name: "sites.csv" }).waitFor();
        await logSettingsRail(page, "before-capture");
        await capture(page, "settings-dive-site-import", scheme, {
          beforeScreenshot: async () => {
            await logSettingsRail(page, "before-screenshot");
            const rail = page.getByRole("navigation", {
              name: staff("settings.main.rail.ariaLabel"),
            });
            await expect(rail.locator('[aria-current="true"]')).toBeVisible();
            await expect(rail.locator('[aria-current="true"]')).toBeInViewport({ ratio: 1 });
          },
        });
      });

      /**
       * Settings' "Data" group when the shop owes unfinished deletions: photos still in storage and an erased
       * diver's records at Stripe. An unfinished erasure is a legal duty, so it is stated, danger-toned.
       */
      test(`settings shows the deletions that didn't finish (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "staffCalendarFeed"]);
        await page.goto("/shop/blue-mantis/settings");
        await page
          .getByRole("region", {
            name: staff("settings.main.dataJobs.mediaDeletions.sectionLabel"),
          })
          .waitFor();
        await page
          .getByRole("region", {
            name: staff("settings.main.dataJobs.processorErasures.sectionLabel"),
          })
          .waitFor();
        await capture(page, "settings-data-unfinished", scheme);
      });

      // The embed settings (ADR 20260726-schedule-embed), with a configured non-loopback APP_HOST, so the
      // generated snippets show.
      test(`the embed settings render true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/embed");
        await page.getByRole("heading", { name: "Website embed" }).waitFor();
        // The snippets are a Client Component: wait for a control it renders once mounted.
        await page
          .getByRole("button", { name: staff("settings.embed.snippetField.copy") })
          .first()
          .waitFor();
        // The preview box is drawn only once its frame has loaded.
        await expect(page.getByTitle(staffCopy("settings.embed.preview"))).not.toHaveClass(
          /\bh-0\b/,
        );
        await capture(page, "settings-embed", scheme);
      });

      // The team at rest: inviting staff, and roles as words behind each row's disclosure.
      test(`the team settings render true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/team");
        await page.getByRole("heading", { level: 1, name: "Team" }).waitFor();
        await capture(page, "settings-team", scheme, { darkPhone: true });
        const credentials = page.locator('details[id^="credentials-"]').first();
        await expect(credentials).toBeVisible();
        await credentials.locator(":scope > summary").click();
        await capture(page, "team-member-credential-summary", scheme, {
          darkPhone: true,
          beforeShot: async () => {
            const summary = credentials.locator(":scope > summary");
            const label = summary.getByText(staffCopy("staffing.credentials.heading"), {
              exact: true,
            });
            const value = summary.locator(":scope > span").last();
            await expect(label).toContainText(staff("staffing.credentials.heading"));
            await expect(value).toHaveText(
              staffCopy("staffing.credentials.onFileCount", { count: 3 }),
            );
            await expect(credentials.locator("ul")).toContainText("Emergency First Response");
            const labelBox = await label.boundingBox();
            const valueBox = await value.boundingBox();
            if (!labelBox || !valueBox) throw new Error("Credential summary did not render");
            expect(
              labelBox.x + labelBox.width <= valueBox.x + 1 ||
                labelBox.y + labelBox.height <= valueBox.y + 1,
            ).toBe(true);
            expect(
              await value.evaluate((element) => element.scrollWidth <= element.clientWidth),
            ).toBe(true);
          },
        });
      });

      test(`the dock rider editor keeps mixed controls on their own rows (${scheme})`, async ({
        page,
      }) => {
        await openReefTrip(page);
        const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/]+)$/)?.[1];
        if (!tripId) throw new Error("The reef trip must identify its trip");
        const rosterConfirmed = liveRosterConfirmation(page, { tripId, checkpoint: "departure" });
        await openTripTab(page, "Manifest");
        await openDeckDetails(page);
        await page.locator("#dock-rider summary").click();
        await rosterConfirmed;
        const form = page.getByTestId("dock-rider-form");
        await capture(page, "manifest-dock-rider-controls", scheme, {
          beforeScreenshot: async () => {
            await expect(
              page.getByText(staffCopy("manifest.rosterUnconfirmed"), { exact: true }),
            ).toHaveCount(0);
          },
          beforeShot: async () => {
            const date = form.locator('input[name="dateOfBirth"]');
            const aboard = form.getByRole("group", { name: staff("desk.dockRider.aboardAs") });
            await expect(date).toBeVisible();
            await expect(aboard).toBeVisible();
            const dateBox = await date.boundingBox();
            const aboardBox = await aboard.boundingBox();
            if (!dateBox || !aboardBox) throw new Error("Dock rider controls did not render");
            expect(aboardBox.y).toBeGreaterThanOrEqual(dateBox.y + dateBox.height);
          },
        });
      });

      // One row's roles open: the checkbox grid inset in its row, no Save, since closing is the save.
      test(`the team roles disclosure renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/team");
        await page.getByRole("heading", { level: 1, name: "Team" }).waitFor();
        const roles = page.getByRole("button", { name: /^Edit roles for / }).first();
        await roles.click();
        await expect(roles).toHaveAttribute("aria-expanded", "true");
        await capture(page, "team-role-disclosure", scheme);
      });

      // The pre-departure checklist (ADR 20260824-pre-departure-safety-check): seeded lines, reorder and
      // delete, the add form.
      test(`the pre-departure checklist settings render true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/safety-checklist");
        await page.getByRole("heading", { level: 1, name: "Pre-departure checklist" }).waitFor();
        await page.getByText("VHF radio checked").waitFor();
        await capture(page, "settings-safety-checklist", scheme);
        await page.locator("#checklist-new summary").click();
        await page.getByLabel(staffCopy("settings.safetyChecklist.addLabel")).waitFor();
        await capture(page, "settings-safety-checklist-add", scheme);
      });

      /**
       * **The first screen a new hire sees**, driven through the real invite: the token is hashed at rest, and
       * the `accountToken` fact re-mints only for an existing account. A fixed email: it renders on screen.
       */
      test(`the staff invite page renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const email = `invite-capture-${scheme}@example.com`;
        await page.goto("/shop/blue-mantis/settings/team");
        // The invite form opens from its button under the team (ideas item 58).
        const inviteSection = page.locator("#invite");
        await inviteSection.locator("summary").click();
        await inviteSection
          .getByLabel(staff("settings.team.invite.fullNameLabel"))
          .fill("Priya Nair");
        await inviteSection.getByLabel(staff("settings.team.invite.emailLabel")).fill(email);
        await inviteSection
          .getByLabel(staff("settings.team.roleLabels.instructor"), { exact: true })
          .check();
        await inviteSection
          .getByRole("button", { name: staff("settings.team.invite.submit") })
          .click();
        await expect(page.getByText(staff("settings.team.notice.invited"))).toBeVisible();

        const values = await seedFacts(request, [
          { name: "accountToken", email, purpose: "invite" },
        ]);
        const { token } = factValue(values, "accountToken");

        await page.goto(`/invite/${token}`);
        // Streams behind a loading.tsx: wait for the page's own h1.
        await page.locator("h1").first().waitFor();
        await page.getByLabel(diver("account.common.password"), { exact: true }).waitFor();
        await capture(page, "staff-invite", scheme);
      });

      // Calendar subscriptions, unsubscribed: a minted feed token differs on every run.
      test(`the calendar settings render true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["noStaffCalendarFeed"]);
        await page.goto("/shop/blue-mantis/me/calendar");
        // Wait on the panel's button: the panels are Client Components, and the heading resolves first.
        await page
          .getByRole("button", { name: staff("calendar.actions.create") })
          .first()
          .waitFor();
        await capture(page, "settings-calendar", scheme);
      });

      // The staffer's own Email settings.
      test(`the email settings render true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/me/email");
        await page
          .getByRole("region", { name: staff("emailSettings.afterHours.heading") })
          .getByRole("switch")
          .waitFor();
        await capture(page, "settings-email", scheme);
      });

      // The Monday email, as the preview renders it from the frozen clock's week.
      test(`the Monday email renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/me/email/preview");
        await page.getByText(/Weeks run Monday to Sunday|no email goes out this Monday/).waitFor();
        await capture(page, "weekly-digest-email", scheme);
      });
    });
  });
}
