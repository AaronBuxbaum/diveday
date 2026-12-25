import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow, openDiverFileGroup } from "./helpers";
import { PAYMENT_HISTORY_CSV } from "./payment-history-fixture";
import {
  createTrip,
  openAddAGuest,
  openTripAbout,
  openTripAboutRow,
  openTripFromBoard,
  openTripTab,
} from "./trip-page-helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const paymentHistoryTwoCopy = staffTranslator("en-US")(
  "settings.import.wizard.paymentHistoryRowsNotice",
  { count: 2 },
);

const whatCopy = staffTranslator("en-US")("settings.import.scopeTable.specialtyCards.what");
const paymentHistoryLineOther2Copy = staffTranslator("en-US")(
  "settings.import.wizard.result.paymentHistoryLine",
  { count: 2 },
);
const importNotAuthorizedCopy = staffTranslator("en-US")("shared.refusal.importNotAuthorized");

/**
 * The contact importer (ADR 20260723-contact-importer, ADR
 * 20260724-import-waiver-acceptance, ADR 20260724-import-verified-cards): the
 * intake side of the portability wedge. The happy path proves a bulk import
 * lands cards verified-and-flagged (with a one-tap staff confirm on the diver's
 * record), leaves an unrecognized medical column behind, and trusts a claimed
 * prior waiver acceptance — and the failure path proves the roster can't be
 * written by staff below owner/manager.
 */

// A rival-style export: pre-split name, a "verified" flag, enriched-air with a
// card number, rental sizes, an unrecognized medical column, a claimed prior
// waiver acceptance, and the prior shop it all came from.
const CONTACTS_CSV = [
  "First Name,Last Name,Email,Cell,Cert Agency,Cert Level,Cert Number,Verified,Nitrox,Nitrox Number,Wetsuit,Medical Notes,Waiver Accepted,Waiver Signed At,Waiver Source",
  "Imported,Ingrid,imported.ingrid@example.com,305-555-0177,PADI,Advanced Open Water,AOW-IMP-1,true,yes,NX-IMP-1,3mm/M,none on file,yes,2025-05-01,Old Blue Reef Divers",
].join("\n");

test.describe("contact import", () => {
  signedInAsOwner();

  test("owner maps unfamiliar customer headers locally and previews repeated-import matches", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings/import");
    const input = page.locator('input[type="file"]').filter({ visible: true });
    await expect(input).toHaveAttribute("data-hydrated", "true");
    await input.setInputFiles({
      name: "customers.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        "Guest,Mailbox,certification_level,certification_number,waiver_accepted\nMapped Morgan,mapped.morgan@example.com,Open Water,MANUAL-MORGAN-1,yes",
      ),
    });
    await page.getByLabel(staff("manifest.deck.guest"), { exact: true }).selectOption("full_name");
    await page.getByLabel("Mailbox", { exact: true }).selectOption("email");
    await expect(page.getByText("Mapped Morgan", { exact: true })).toBeVisible();
    await expect(
      page.getByText(staffTranslator("en-US")("settings.import.wizard.manualEvidenceNotice")),
    ).toBeVisible();
    await page.getByRole("button", { name: staff("settings.import.wizard.checkMatches") }).click();
    await expect(
      page.getByText(staff("settings.import.wizard.outcomes.create"), { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Import 1 contact/ }).click();
    await expect(page.getByText(/Imported. 1 added/)).toBeVisible();
    await expect(page.getByText(/1 waiver imported as accepted/)).toHaveCount(0);
    await input.setInputFiles({
      name: "corrected.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("full_name,email\nMapped Morgan,mapped.morgan@example.com"),
    });
    await page.getByRole("button", { name: staff("settings.import.wizard.checkMatches") }).click();
    await expect(
      page.getByText(staff("settings.import.wizard.outcomes.update"), { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Import 1 contact/ })).toBeEnabled();
    await expect(page.getByText(/Imported. 1 added/)).toHaveCount(0);
  });

  test("owner imports a CSV: cards land verified-and-flagged with a one-tap confirm, an unrecognized medical column is left behind, and a claimed waiver is trusted and marked imported", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings/import");
    await expect(
      page.getByRole("heading", { name: staff("settings.data.import"), level: 1 }),
    ).toBeVisible();
    // The preview runs in the browser, so a file chosen before hydration is lost.
    await expect(page.locator('input[type="file"]').filter({ visible: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );

    // The full reference stays available before choosing a file.
    await page.getByText(staff("settings.import.comesAcross.heading"), { exact: true }).click();
    await expect(
      page.getByText(staff("settings.import.scopeTable.signedWaivers.what")),
    ).toBeVisible();

    await page.setInputFiles('input[type="file"]', {
      name: "contacts.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(CONTACTS_CSV, "utf-8"),
    });

    // Preview: one importable row, the verified-and-flagged card note, the
    // medical column called out as deliberately dropped, and the waiver claim
    // called out as trusted.
    await expect(page.getByText(staff("settings.import.wizard.stats.diversInFile"))).toBeVisible();
    await expect(
      page.getByText(/Certification imported as verified from your records/),
    ).toBeVisible();
    await expect(page.getByText(/Left behind on purpose/)).toBeVisible();
    await expect(page.getByText(/Medical Notes/)).toBeVisible();
    await expect(
      page.getByText(/trusted from the prior shop, medical clearance included/),
    ).toBeVisible();
    await expect(
      page.getByText(staff("settings.import.wizard.table.waiverAcceptedImported")),
    ).toBeVisible();

    await page.getByRole("button", { name: /Import 1 contact/ }).click();
    await expect(page.getByText(/Imported\. 1 added/)).toBeVisible();
    await expect(
      page.getByText(/imported, flagged imported, with a one-tap confirm on each/),
    ).toBeVisible();
    await expect(page.getByText(/1 waiver imported as accepted/)).toBeVisible();

    // The person is now on the roster — once, as one row, which is the door to
    // their record (ADR 20260827-people-not-lists). The soft "to confirm" nudge
    // no longer rides the row: the roster badges only exceptions, and the whole
    // content of the "Needs attention" view is the same evidence, so asking the
    // view for her is the stronger assertion — it runs through the WHERE clause
    // rather than through a count the row rendered.
    await page.goto(
      "/shop/blue-mantis/divers?filter=needs_attention&q=imported.ingrid@example.com",
    );
    const row = page.getByRole("listitem").filter({ hasText: "Imported Ingrid" });
    await expect(row).toHaveCount(1);

    // On the diver's record, the imported cards show verified + imported and a
    // one-tap Confirm card (a level card and a nitrox card); confirming one
    // clears its nudge but keeps the imported flag.
    await page.getByRole("link", { name: /Imported Ingrid/ }).click();
    // The cards are behind the record's Certification records door (slice A).
    await openDiverFileGroup(page, "Certification records");
    await expect(page.getByText("Old Blue Reef Divers").first()).toBeVisible();
    // A level card's confirm stays one tap: it clears a soft nudge, not a gate —
    // that card already satisfied readiness on arrival (H-20260725-two-findings-dive-domain scopes the
    // attestation to the confirms that open something).
    const levelCard = page.locator("li").filter({ hasText: "PADI · Advanced Open Water" });
    await levelCard.getByRole("button", { name: "Confirm certification" }).click();
    await expect(levelCard.getByRole("button", { name: "Confirm certification" })).toHaveCount(0);
    // Provenance survives the confirm — that is the contract, and it now reads
    // on the card's own small-print line beside the card number rather than as
    // a pill in the button row (`CardStatusMark`), so this matches the source
    // as well as the flag instead of anchoring at the start of a lone element.
    await expect(
      levelCard.getByText(/imported · Old Blue Reef Divers/i).filter({ visible: true }),
    ).toBeVisible();
  });
});

/**
 * Imported specialty cards (ADR 20260725-import-specialty-cards). A specialty
 * card comes across verified and flagged like any other, but it is the one card
 * whose *gate* waits on the staff confirm — so this walks the whole arc: import,
 * book the diver onto a specialty-gated trip, see the blocker, tap confirm, see
 * it clear. The card is a specialty row in a certification-style file, which is
 * the shape a rival's cert export actually emits.
 */
// One row per card, the shape a real certification export emits: the same diver
// on two rows, sharing the one PADI number that identifies them. Row 2 must add
// its specialty card to row 1's diver rather than be discarded as a duplicate
// person.
const SPECIALTY_CSV = [
  "Full Name,Email,Cert Agency,Cert Level,Cert Number,DAN Number,Waiver Source",
  "Deep Dana,deep.dana@example.com,PADI,Rescue Diver,PADI-9001,DAN #4242,Old Blue Reef Divers",
  "Deep Dana,deep.dana@example.com,PADI,Deep Diver,PADI-9001,,Old Blue Reef Divers",
].join("\n");

test.describe("contact import — specialty cards", () => {
  signedInAsOwner();

  test("an imported specialty card holds its dive until a staffer confirms it, then clears", async ({
    page,
  }) => {
    // Six full-page navigations plus a trip/roster setup and a confirm-card
    // flow — same aggregate-cost reasoning as the visual specs'
    // `test.setTimeout` and role-permissions.spec.ts's captain test: many
    // real, sequential steps under 2-worker load add up past the default 15s
    // budget even though no individual step is stuck.
    test.setTimeout(30_000);
    await page.goto("/shop/blue-mantis/settings/import");
    // The full provenance reference remains reachable below the upload workflow.
    await page.getByText(staff("settings.import.comesAcross.heading"), { exact: true }).click();
    await expect(page.getByText(whatCopy)).toBeVisible();
    await expect(page.locator('input[type="file"]').filter({ visible: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );

    await page.setInputFiles('input[type="file"]', {
      name: "specialties.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(SPECIALTY_CSV, "utf-8"),
    });
    await expect(page.getByText(/Specialty certification imported as verified/)).toBeVisible();
    // Row 2 is the same diver, and says so rather than reading "skipped".
    await expect(page.getByText(/same diver as row 1/)).toBeVisible();
    await page.getByRole("button", { name: /Import 1 contact/ }).click();
    await expect(page.getByText(/Imported\. 1 added/)).toBeVisible();
    await expect(page.getByText(/1 specialty certification/)).toBeVisible();
    await expect(page.getByText(/1 row\(s\) added certifications to a diver/)).toBeVisible();
    await expect(
      page.getByText(/A dive that requires one of those specialties waits/),
    ).toBeVisible();

    // A trip that requires the deep specialty, and the imported diver on it.
    const title = `Deep Import Run ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(5),
      departsAt: "08:00",
      returnsAt: "12:00",
      capacity: 4,
    });

    await page.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(page, title);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    const tripUrl = page.url();
    // The requirements form waits behind its Edit disclosure (summary-first
    // Overview).
    await openTripAbout(page);
    await openTripAboutRow(page, "Who can book");
    await page.getByRole("checkbox", { name: "Deep" }).check();
    await page.getByRole("button", { name: /Save requirements/ }).click();
    await expect(page.getByRole("status")).toBeVisible();
    // The save lands on Details, beside its form; the roster is the Trip page.
    await openTripTab(page, "Trip");

    const returningDiverSearch = await openAddAGuest(page);
    const addDiver = page.locator("#add-a-booking");
    await returningDiverSearch.fill("Deep Dana");
    await returningDiverSearch.press("Enter");
    await addDiver.getByRole("button", { name: "Add Deep Dana to the trip" }).click();

    // The card is on file and verified — and the dive still waits, which is the
    // whole point of the decision. The blocker names the fix, not just the fault.
    await expect(
      page.getByText(/came across in an import, and a staffer needs to confirm it/),
    ).toBeVisible();

    // One tap on the diver's record clears it.
    await page.goto("/shop/blue-mantis/divers?q=deep.dana@example.com");
    await page.getByRole("link", { name: /Deep Dana/ }).click();
    await openDiverFileGroup(page, "Certification records");
    await expect(page.getByText("imported · Old Blue Reef Divers").first()).toBeVisible();
    // Both cards came across on one diver — row 2 added to row 1's diver rather
    // than being dropped — and the specialty badge does not read like a
    // hand-verified card while its gate is still shut.
    await expect(page.getByText("PADI · Deep")).toBeVisible();
    await expect(page.getByText("PADI · Rescue Diver")).toBeVisible();
    await expect(page.getByText(staff("divers.shared.cardStatus.confirmToClear"))).toBeVisible();
    // One tap, the same control the level card beside it wears
    // (ADR 20260814-one-tap-imported-card-confirm). The gate is still per-card:
    // nothing about this diver's Deep card counts until a staffer confirms it.
    const deepCard = page.locator("li").filter({ hasText: "PADI · Deep" });
    await deepCard.getByRole("button", { name: "Confirm certification" }).click();
    // Wait for the gate to actually clear before navigating: `MarkCertifiedControl`
    // is a `useActionState` form that re-renders this row in place and never
    // redirects, so there is no URL to wait on — the row's own text is the only
    // proof the write landed. The same string is asserted *visible* a few lines
    // above, deliberately adjacent: a `toHaveCount(0)` on a string that no longer
    // exists anywhere would pass without proving anything.
    await expect(page.getByText(staff("divers.shared.cardStatus.confirmToClear"))).toHaveCount(0);

    await page.goto(tripUrl);
    await expect(page.getByText(/came across in an import/)).toHaveCount(0);
  });
});

/**
 * Imported prior visits (ADR 20260725-import-prior-visits). The file is the
 * shape a booking platform actually exports — one row per booking, the same
 * customer repeated — and the flow proves the two things that make this safe to
 * ship: the history lands on the diver's profile marked as imported, and a
 * second run of the same file does not double it.
 */
const BOOKINGS_CSV = [
  "Customer Name,Email,Booking Date,Tour Name,Booking Status,Total,Booking ID",
  "Regular Rosa,regular.rosa@example.com,2024-06-12,Two-tank Molasses Reef,Completed,$165.00,FH-9001",
  "Regular Rosa,regular.rosa@example.com,2025-01-20,Night dive Benwood,Cancelled,$95.00,FH-9002",
  "Regular Rosa,regular.rosa@example.com,2025-08-03,Drift the Wall,Completed,$180.00,FH-9003",
].join("\n");

test.describe("contact import — prior visits", () => {
  signedInAsOwner();

  test("a bookings export becomes one diver with their visit history, and re-importing it doesn't double that history", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings/import");
    // The disclosed reference keeps the full meaning of imported visits.
    await page.getByText(staff("settings.import.comesAcross.heading"), { exact: true }).click();
    await expect(page.getByText(staff("settings.import.scopeTable.pastVisits.what"))).toBeVisible();
    await expect(page.locator('input[type="file"]').filter({ visible: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );

    await page.setInputFiles('input[type="file"]', {
      name: "bookings.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(BOOKINGS_CSV, "utf-8"),
    });

    // Three booking rows, one diver: the preview says so before anything is written.
    await expect(page.getByText(/3 rows record a past visit/)).toBeVisible();
    await expect(page.getByText(/See .What comes across. below/)).toBeVisible();
    await page.getByRole("button", { name: /Import 1 contact/ }).click();
    await expect(page.getByText(/Imported\. 1 added/)).toBeVisible();
    await expect(page.getByText(/3 past visits added to divers’ shop history/)).toBeVisible();

    // On the diver's record the history reads as history: the old system's own
    // words, marked imported, and never a link to a trip that doesn't exist here.
    await page.goto("/shop/blue-mantis/divers?q=regular.rosa@example.com");
    await page.getByRole("link", { name: /Regular Rosa/ }).click();
    const history = page.getByRole("region", { name: staff("divers.story.heading") });
    await expect(
      history.getByText(/3 visits came across from your previous system/).filter({ visible: true }),
    ).toBeVisible();
    await expect(
      history.getByText(/booking records, not dive records/).filter({ visible: true }),
    ).toBeVisible();
    await expect(
      history.getByText("Two-tank Molasses Reef").filter({ visible: true }),
    ).toBeVisible();
    await expect(history.getByText("$165.00").filter({ visible: true })).toBeVisible();
    // The cancelled booking is shown as cancelled, not quietly counted as a dive.
    await expect(history.getByText("Cancelled").filter({ visible: true })).toBeVisible();
    await expect(history.getByRole("link", { name: "Drift the Wall" })).toHaveCount(0);

    // Re-running the same export is the normal thing an owner does as their
    // roster grows — it must update, never double.
    await page.goto("/shop/blue-mantis/settings/import");
    await expect(page.locator('input[type="file"]').filter({ visible: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.setInputFiles('input[type="file"]', {
      name: "bookings.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(BOOKINGS_CSV, "utf-8"),
    });
    await page.getByRole("button", { name: /Import 1 contact/ }).click();
    await expect(page.getByText(/were already imported and were left as they are/)).toBeVisible();

    await page.goto("/shop/blue-mantis/divers?q=regular.rosa@example.com");
    await page.getByRole("link", { name: /Regular Rosa/ }).click();
    await expect(
      page
        .getByRole("region", { name: staff("divers.story.heading") })
        .getByText(/3 visits came across/)
        .filter({ visible: true }),
    ).toBeVisible();
  });
});

/**
 * **Seats sold in the old system are named, not filed** (market sheet
 * 2026-10-22, item 3). A booking after the shop's today is not a visit: the
 * preview counts and lists it, and the "Past visits" tile leaves it out.
 * Preview only; nothing is committed.
 */
test.describe("contact import — bookings after today", () => {
  signedInAsOwner();

  test("the preview counts the bookings after today, names the system, and lists them", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings/import?from=fareharbor");
    await expect(page.locator('input[type="file"]').filter({ visible: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.setInputFiles('input[type="file"]', {
      name: "bookings.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        [
          "Customer Name,Email,Booking Date,Tour Name,Booking ID",
          "Sold Sally,sold.sally@example.com,2020-03-14,Two-tank Molasses Reef,FH-E2E-1",
          "Sold Sally,sold.sally@example.com,2099-11-14,Night dive Benwood,FH-E2E-2",
          "Future Fred,future.fred@example.com,2099-12-01,Discover Scuba,FH-E2E-3",
        ].join("\n"),
        "utf-8",
      ),
    });
    // The whole sentence is pinned in import-copy.test.ts; here, its count and system.
    await expect(page.getByText(/^2 bookings are after today\..+FareHarbor/)).toBeVisible();
    const list = page.getByRole("list", { name: /bookings are after today/ });
    await expect(list.getByRole("listitem")).toHaveText([
      /Nov\s14,\s2099 · Sold Sally · Night dive Benwood/,
      /Dec\s1,\s2099 · Future Fred · Discover Scuba/,
    ]);
    await expect(page.getByText("1 row records a past visit.", { exact: false })).toBeVisible();
  });
});

/**
 * Payment history is useful migration evidence but deliberately does not
 * manufacture a DiveDay order, booking payment, or Stripe confirmation. This
 * walks the staff path from a source export through the visible unverified
 * rows and the separately-labelled revenue/refund contribution.
 */
test.describe("contact import — payment and receipt history", () => {
  signedInAsOwner();

  test("source payments and refunds stay visibly unverified while tracing the aggregate back to Orders", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings/import");
    await expect(page.locator('input[type="file"]').filter({ visible: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );

    await page.setInputFiles('input[type="file"]', {
      name: "payment-history.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(PAYMENT_HISTORY_CSV, "utf-8"),
    });
    await expect(page.getByText(paymentHistoryTwoCopy)).toBeVisible();
    await page.getByRole("button", { name: "Import 1 contact" }).click();
    await expect(page.getByText(paymentHistoryLineOther2Copy)).toBeVisible();

    await page.goto("/shop/blue-mantis/orders?from=2026-03-01&to=2026-03-31&range=custom");
    const history = page.getByRole("region", {
      name: staff("orders.index.importedHistory.sectionLabel"),
    });
    await expect(history).toBeVisible();
    // History from another system is one disclosure row at the foot of the day
    // ledger now, not a second standing table (ADR
    // 20260827-clearwater-surface-language, slice 6f) — so reading it is a tap.
    await expect(
      history.getByText(staff("orders.index.importedHistory.unverified")).first(),
    ).toBeVisible();
    await history.locator("summary").click();
    await expect(history.getByText("Source Sloane").first()).toBeVisible();
    await expect(
      history.getByText(staff("orders.index.importedHistory.direction.payment")),
    ).toBeVisible();
    await expect(
      history.getByText(staff("orders.index.importedHistory.direction.refund")),
    ).toBeVisible();
    await expect(history.getByText("Stripe reference: pi_legacy_1001")).toBeVisible();
    await expect(history.getByRole("link", { name: "Source Sloane" }).first()).toHaveAttribute(
      "href",
      /\/shop\/blue-mantis\/divers\//,
    );
    // The receipt, in the row's second cell, opens the receipt — not the
    // diver. The name's row-opening overlay once covered the whole row, so a
    // pointer on the receipt landed on the diver's record (#1989).
    const receipt = history.getByRole("link", { name: "Receipt REC-1001" });
    await expect(receipt).toBeVisible();
    // `elementFromPoint` answers only inside the viewport, and this table is
    // at the foot of the page.
    await receipt.scrollIntoViewIfNeeded();
    const hit = await receipt.evaluate((link) => {
      const box = link.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return top === link || link.contains(top);
    });
    expect(hit).toBe(true);
    const [receiptTab] = await Promise.all([page.waitForEvent("popup"), receipt.click()]);
    expect(new URL(receiptTab.url()).pathname).toBe("/import-receipts/rec-1001.pdf");
    await receiptTab.close();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/orders\?/);

    await page.goto("/shop/blue-mantis/reports?month=2026-03");
    const importedNotice = page.getByRole("region", {
      name: staff("reports.importedHistory.sectionLabel"),
    });
    await expect(importedNotice).toContainText("source payments");
    await expect(importedNotice).toContainText("source refunds");
    const historyLink = importedNotice.getByRole("link", {
      name: staff("reports.importedHistory.viewOrders"),
    });
    const historyLinkBox = await historyLink.boundingBox();
    if (!historyLinkBox) throw new Error("Imported-history review link is missing");
    // Bounding boxes come back as 43.99993896484375px for a 44px link; restore
    // Chromium's 1/64px layout precision, as visual-consistency.spec.ts does.
    expect(Math.round(historyLinkBox.height * 64) / 64).toBeGreaterThanOrEqual(44);
    const emptySeatLinks = page
      .getByRole("region", { name: staff("reports.emptySeats.heading") })
      .getByRole("link");
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const targets = await emptySeatLinks.evaluateAll((links) =>
        links.map((link) => {
          const box = link.getBoundingClientRect();
          return {
            width: box.width,
            height: box.height,
            fontSize: Number.parseFloat(getComputedStyle(link).fontSize),
            href: link.getAttribute("href"),
          };
        }),
      );
      expect(targets.length).toBeGreaterThan(0);
      for (const target of targets) {
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.height).toBeGreaterThanOrEqual(44);
        expect(target.fontSize).toBeGreaterThanOrEqual(16);
        expect(target.href).toMatch(/^\/shop\/blue-mantis\/trips\//);
      }
    }
    await historyLink.click();
    await expect(page).toHaveURL(
      /\/shop\/blue-mantis\/orders\?from=2026-03-01&to=2026-03-31&range=custom/,
    );
    await expect(
      page.getByRole("region", { name: staff("orders.index.importedHistory.sectionLabel") }),
    ).toContainText("Source Sloane");
  });
});

test.describe("contact import — explicit bounds (CR-016)", () => {
  signedInAsOwner();

  test("a file with too many columns is rejected client-side with a friendly reason", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings/import");
    await expect(page.locator('input[type="file"]').filter({ visible: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    // MAX_IMPORT_COLUMNS is 64 in src/lib/records/import/fields.ts (raised for the column-heavy
    // bookings exports prior visits read) — 66 headers trips the limit without
    // needing a slow multi-megabyte fixture.
    const headers = ["full_name", ...Array.from({ length: 65 }, (_, i) => `col${i}`)].join(",");
    const oversizedCsv = `${headers}\nAda,${"x,".repeat(65)}x`;

    await page.setInputFiles('input[type="file"]', {
      name: "too-wide.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(oversizedCsv, "utf-8"),
    });

    await expect(page.getByText(/too many columns/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Import/ })).toHaveCount(0);
  });
});

test.describe("import ↔ switching guides", () => {
  signedInAsOwner();

  test("the import page links out to a matching switching guide, and a guide's CTA deep-links back to this shop's import page", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings/import");
    // **`exact`, on all three.** An accessible name matches as a
    // case-insensitive *substring* by default, so "EVE" also matched a
    // settings-rail row named "Seasons and events" the day that row landed
    // (issue #1485) — a strict-mode violation naming two links, in a spec that
    // has nothing to do with either. The incumbent's name is the whole name of
    // the link this test means; nothing here wants a substring.
    await expect(page.getByRole("link", { name: "EVE", exact: true })).toHaveAttribute(
      "href",
      "/switching/eve",
    );
    await expect(page.getByRole("link", { name: "DiveShop360", exact: true })).toHaveAttribute(
      "href",
      "/switching/diveshop360",
    );
    await expect(page.getByRole("link", { name: "a spreadsheet", exact: true })).toHaveAttribute(
      "href",
      "/switching/spreadsheet",
    );

    await page.goto("/switching/eve");
    await page.getByRole("link", { name: diver("switching.common.openImportCta") }).click();
    // The guide names itself, so the preview can say which system sold the
    // bookings after today.
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/settings\/import\?from=eve$/);
  });
});

test.describe("as captain", () => {
  signedInAs("captain");

  test("import is refused for staff below owner/manager", async ({ page }) => {
    // A captain is staff everywhere else, but the importer writes the whole
    // roster, so the surface doesn't exist for them — bounced with the reason
    // said out loud, the same explained-landing rule every other gate refusal
    // follows. The landing is Today, not Settings: Settings takes the same
    // owner/manager gate now, so landing there would bounce them again and
    // lose the reason. FlashParams strips the query, so assert the banner text
    // rather than the URL param.
    await page.goto("/shop/blue-mantis/settings/import");
    await expect(page).toHaveURL(/\/shop\/blue-mantis(\?.*)?$/);
    await expect(page.getByText(importNotAuthorizedCopy)).toBeVisible();
    await expect(page.locator('input[type="file"]').filter({ visible: true })).toHaveCount(0);
  });
});

test("owner reviews mapped gear history and sees repeat-import and correction outcomes", async ({
  page,
  privateShop,
}) => {
  const copy = staffTranslator("en-US");
  await page.goto(`/shop/${privateShop.slug}/settings/import?what=gear`);
  const input = page.locator('input[type="file"]');
  const upload = {
    name: "service.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Tag,serviced_on\nCSV-REVIEW-REG,2026-01-01\nCSV-REVIEW-BAD,not-a-date"),
  };
  await input.setInputFiles(upload);
  await page.getByLabel("1. Tag", { exact: true }).selectOption("gear_label");
  await page.getByRole("button", { name: copy("gear.import.existing.review") }).click();
  await expect(
    page.getByRole("link", { name: copy("gear.import.existing.correction") }),
  ).toBeVisible();
  await page.getByRole("button", { name: `${copy("gear.import.existing.submit")} (1)` }).click();
  await expect(page.getByText(copy("gear.import.existing.result"))).toBeVisible();
  await expect(
    page.getByText(copy("gear.import.existing.eventsAdded"), { exact: true }).locator(".."),
  ).toContainText("1");
  await expect(
    page.getByText(copy("gear.import.existing.rowsSkipped"), { exact: true }).locator(".."),
  ).toContainText("1");
  await input.setInputFiles(upload);
  await page.getByLabel("1. Tag", { exact: true }).selectOption("gear_label");
  await page.getByRole("button", { name: copy("gear.import.existing.review") }).click();
  const repeatedOutcome = page
    .getByRole("row")
    .filter({ hasText: "CSV-REVIEW-REG" })
    .getByRole("cell")
    .nth(1);
  await expect(repeatedOutcome).toContainText(copy("gear.import.existing.duplicate"));
  await expect(repeatedOutcome).toContainText(
    copy("gear.import.existing.issues.service_already_recorded"),
  );
  await expect(repeatedOutcome).not.toContainText("service_already_recorded");
  const correction = page.getByRole("link", { name: copy("gear.import.existing.correction") });
  await expect(correction).toBeVisible();
  const correctionCsv = decodeURIComponent((await correction.getAttribute("href")) ?? "");
  expect(correctionCsv).toContain("CSV-REVIEW-REG");
  expect(correctionCsv).toContain("service_already_recorded");
  expect(correctionCsv).toContain("invalid_service_date");
});
