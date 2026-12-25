/**
 * Visual captures: Claude's assists, lit.
 *
 * One of the per-feature `e2e/visual-*.spec.ts` files; the capture mechanics are
 * `e2e/visual-harness.ts`, and the procedure is the e2e-and-visual skill.
 */
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { demoEmail } from "../src/lib/messages/simulator-email";
import { offlineCopySaved, openDeckDetails } from "./deck-helpers";
import { openIfClosed } from "./dom-helpers";
import { expect, test } from "./fixtures";
import { openDiverFileGroup } from "./helpers";
import { seedFacts } from "./shop-facts";
import {
  openTripAbout,
  openTripAboutRow,
  openTripFromBoard,
  openTripTab,
} from "./trip-page-helpers";
import { FLOW_TIMEOUT_MS, SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard } from "./visual-harness";
import { liveRosterConfirmation, REEF_TRIP, SAILED_TRIP } from "./visual-scenes";

/**
 * The diver on the waiting review the `claudeAssists` fact (`review: true`) seeds:
 * the first name, A to Z, among the seats on the latest sailed departure.
 */
const WAITING_REVIEW_DIVER = "Carmen Ruiz";

const staff = staffTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

/**
 * **Claude's assists, lit** (ADR 20261018-claude-assists): the inbox row with
 * its intent and translation, the reply draft, the website setup tab, the
 * import mapping, the card-photo prefill, the review flags, the Draft buttons
 * on a departure and a dive site, the sightings box and the recap line.
 *
 * Every shop the fleet holds is a demo, and a demo is dark, so each test takes
 * a minted shop and the `claudeAssists` fact (`POST /api/test/shop`) clears its
 * demo flag and arms the canned provider for it: every answer comes from
 * `src/features/ai/assists/e2e-fixtures.ts` and nothing leaves the machine. The
 * private-shop teardown disarms it and drops it. Light only: the assists draw with the page's own controls,
 * and dark already shoots those.
 *
 * **A pinned identity**, for the same reason `manifest-emergency-empty` has
 * one: the minted shop's name renders in the staff header.
 */
test.describe("light mode — Claude's assists, lit", () => {
  test.use({
    colorScheme: "light",
    viewport: { width: 1280, height: 800 },
    privateShopSlug: "lit-lantern-dive-co",
  });

  async function lit(
    request: APIRequestContext,
    slug: string,
    body: () => Promise<void>,
  ): Promise<void> {
    await seedFacts(request, [{ name: "claudeAssists", review: true }], { slug });
    await body();
  }

  /** The page again until `target` shows: these assists read after the response. */
  async function reloadUntil(page: Page, target: Locator): Promise<void> {
    await expect(async () => {
      await page.reload();
      await expect(target).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  }

  test("the inbox row and the reply draft", async ({ page, request, privateShop }) => {
    test.setTimeout(FLOW_TIMEOUT_MS);
    await lit(request, privateShop.slug, async () => {
      const sent = await request.post("/api/test/inbound-message", {
        data: {
          shopSlug: privateShop.slug,
          from: demoEmail("Diego Alvarez"),
          channel: "email",
          body: "Hola, ¿podemos cambiar el buceo al domingo? Gracias",
        },
      });
      expect(sent.ok()).toBe(true);
      await page.goto(`/shop/${privateShop.slug}/inbox`);
      const row = page.getByRole("listitem").filter({ hasText: "Hola, ¿podemos cambiar" });
      await reloadUntil(page, row.getByText(staff("assistsFront.inbox.intent.move")));
      const late = page.getByRole("listitem").filter({ hasText: "traffic on the causeway" });
      const enquiry = page.getByRole("listitem").filter({ hasText: "Night dives next month?" });
      await reloadUntil(page, enquiry.getByText(staff("assistsFront.inbox.intent.question")));
      await expect(late.getByText(staff("assistsFront.inbox.intent.late"))).toBeVisible();
      await expect(late.getByText(staff("assistsFront.inbox.intent.move"))).toHaveCount(0);
      await expect(enquiry.getByText(staff("assistsFront.inbox.intent.move"))).toHaveCount(0);
      await expect(row.getByText(/^In Spanish: /)).toBeVisible();
      await capture(page, "assist-inbox-row", "light");

      // The list offers a conventional options menu; drafting happens on the record.
      await row.getByRole("button", { name: "More for the message from Diego Alvarez" }).click();
      await expect(row.getByRole("button", { name: "Draft response", exact: true })).toHaveCount(0);
      await expect(row.getByRole("link", { name: staff("inbox.replyByEmail") })).toBeVisible();
      // Preserve the capture name so CI can compare the changed inbox surface.
      await capture(page, "assist-inbox-response-draft", "light");
      await page.setViewportSize({ width: 390, height: 844 });
      const reply = row.getByRole("link", { name: staff("inbox.replyByEmail") });
      await reply.scrollIntoViewIfNeeded();
      await reply.click({ trial: true });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.keyboard.press("Escape");
      await row.getByRole("link", { name: "Diego Alvarez" }).click();
      await page.waitForURL(/\/divers\/[0-9a-f-]{36}/);
      const conversation = page.getByRole("region", { name: staff("inbox.thread.heading") });
      await conversation
        .getByRole("button", { name: staff("assistsFront.conversation.draft") })
        .click();
      await expect(conversation.locator("textarea").first()).toHaveValue(
        /Thanks for getting in touch/,
      );
      await page.mouse.move(0, 0);
      await capture(page, "assist-reply-draft", "light");
    });
  });

  // **Notes for AI** (Aaron, 2026-10-22 and 10-23): under the AI switch in
  // Settings, drawn only while the shop's assists are lit. An owner writes a
  // fact once and saves it with the page's one Save.
  test("the notes for AI under the AI switch", async ({ page, request, privateShop }) => {
    await lit(request, privateShop.slug, async () => {
      await page.goto(`/shop/${privateShop.slug}/settings/features`);
      const notes = page.locator("li#replyNotes");
      const box = notes.getByLabel(staff("settings.main.features.replyNotes.label"));
      const typed = "Park behind the shop by the tank racks. The gate opens at 7:15.";
      // The staff chrome hydrating says nothing about this box: a fill that lands
      // before React owns it is cut beside the old notes (#2973). The exact value,
      // after the fill and after the save, so a doubled note fails here.
      await expect(box).toHaveAttribute("data-hydrated", "true");
      await box.fill(typed);
      await expect(box).toHaveValue(typed);
      await page
        .getByRole("button", { name: staff("settings.main.features.save"), exact: true })
        .click();
      await page.waitForURL(/notice=feature-saved/);
      await expect(box).toHaveValue(typed);
      // The save's "Saved" toast leaves on its own timer; the capture is of
      // the notes at rest, so it waits for the toast to show and then to go,
      // never for whichever side of the timer the shot happened to land on.
      const saved = page
        .getByRole("status")
        .filter({ hasText: staff("settings.main.features.saved") });
      await expect(saved).toBeVisible();
      await expect(saved).toBeHidden();
      await page.locator("li#replyNotes").scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await capture(page, "assist-reply-notes", "light");
    });
  });

  test("the website setup tab and the import mapping", async ({ page, request, privateShop }) => {
    test.setTimeout(FLOW_TIMEOUT_MS);
    await lit(request, privateShop.slug, async () => {
      await page.goto(`/shop/${privateShop.slug}/settings/import?what=website`);
      const read = page.getByRole("button", { name: staff("assistsFront.setup.read") });
      await page
        .locator("form", { has: read })
        .getByLabel(staff("assistsFront.setup.siteLabel"))
        .fill("https://lit-lantern.example.com");
      await read.click();
      await page.waitForURL(/notice=setup-read/);
      const readNotice = page
        .getByRole("status")
        .filter({ hasText: staff("assistsFront.setup.notices.read") });
      await expect(readNotice).toBeVisible();
      await expect(readNotice).toBeHidden();
      await page.mouse.move(0, 0);
      await capture(page, "assist-website-setup", "light");

      await page.goto(`/shop/${privateShop.slug}/settings/import`);
      const file = page.locator('input[type="file"]');
      await expect(file).toHaveAttribute("data-hydrated", "true");
      await file.setInputFiles({
        name: "divers.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          "name,email,Cell Ph,Cert Level\n" +
            "Rosa Vega,rosa.vega@example.com,305 555 0144,Adv OW\n" +
            "Tomas Reyes,tomas.reyes@example.com,305 555 0177,Adv OW\n",
        ),
      });
      await page.getByRole("button", { name: staff("assistsFront.import.map") }).click();
      await page
        .getByText(/, suggested$/)
        .first()
        .waitFor();
      await page.mouse.move(0, 0);
      await capture(page, "assist-import-mapping", "light");
    });
  });

  test("the card-photo prefill and the review flags", async ({ page, request, privateShop }) => {
    test.setTimeout(FLOW_TIMEOUT_MS);
    await lit(request, privateShop.slug, async () => {
      await page.goto(`/shop/${privateShop.slug}/divers`);
      await page
        .getByRole("link", { name: /Adaeze Nwosu/ })
        .first()
        .click();
      await page.waitForURL(/\/divers\/[0-9a-f-]{36}/);
      const group = await openDiverFileGroup(page, "Certification records");
      await group.getByText("Add certification", { exact: true }).click();
      const form = page
        .locator("form", {
          has: page.getByRole("button", {
            name: staff("divers.certifications.captureForReview"),
            exact: true,
          }),
        })
        .filter({ visible: true });
      await form
        .locator('input[type="file"][accept="image/*"]')
        .setInputFiles("public/dive-sites/AtlanticGoliathGrouper.jpg");
      await expect(form.getByLabel("Certification number")).toHaveValue("OW-48213");
      await page.mouse.move(0, 0);
      await capture(page, "assist-card-photo", "light");

      await page.goto(`/shop/${privateShop.slug}/reviews`);
      await reloadUntil(
        page,
        page.getByText(staff("deskAssists.reviewFlags.contact_info"), { exact: true }).first(),
      );
      await expect(page.getByText(WAITING_REVIEW_DIVER, { exact: true })).toBeVisible();
      await page.mouse.move(0, 0);
      await capture(page, "assist-review-flags", "light");
    });
  });

  test("the Draft buttons on a departure and a dive site", async ({
    page,
    request,
    privateShop,
  }) => {
    test.setTimeout(FLOW_TIMEOUT_MS);
    await lit(request, privateShop.slug, async () => {
      await page.goto(`/shop/${privateShop.slug}/schedule/board`);
      await openTripFromBoard(page, REEF_TRIP);
      await openTripAbout(page);
      await openTripAboutRow(page, "Name and description");
      await page.getByRole("button", { name: staff("deskAssists.draft"), exact: true }).click();
      await expect(page.locator('textarea[name="description"]')).toHaveValue(
        /a crew who know the reef well/,
      );
      // The Spanish box is for a description already on file, so save first.
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("status")).toContainText(staff("trips.notices.saved"));
      await page.getByRole("button", { name: staff("deskAssists.translate.draft") }).click();
      await expect(
        page.getByLabel(staff("deskAssists.translate.descriptionLabel"), { exact: true }),
      ).toHaveValue(/español/);
      await page.mouse.move(0, 0);
      await capture(page, "assist-trip-draft", "light");

      await page.goto(`/shop/${privateShop.slug}/dive-sites`);
      await page.getByRole("link", { name: "Molasses Reef", exact: true }).first().click();
      await page.getByRole("heading", { level: 1, name: "Molasses Reef" }).waitFor();
      await page.getByRole("button", { name: staff("deskAssists.siteBrief.draft") }).click();
      await expect
        .poll(() =>
          page
            .locator("textarea")
            .evaluateAll((boxes) =>
              boxes.some(
                (box) => box instanceof HTMLTextAreaElement && box.value.includes("sand edge"),
              ),
            ),
        )
        .toBe(true);
      await page.mouse.move(0, 0);
      await capture(page, "assist-site-brief", "light");
    });
  });

  test("the sightings box and the recap line", async ({ page, request, privateShop }) => {
    test.setTimeout(FLOW_TIMEOUT_MS);
    await lit(request, privateShop.slug, async () => {
      await page.goto(`/shop/${privateShop.slug}`);
      await page.getByRole("link", { name: SAILED_TRIP, exact: true }).first().click();
      await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);
      await openTripTab(page, "Manifest");
      await offlineCopySaved(page);
      await openDeckDetails(page);
      const confirmed = liveRosterConfirmation(page, {
        tripId: new URL(page.url()).pathname.split("/")[4],
        checkpoint: "after_dive_1",
      });
      await page
        .getByRole("link", { name: "After dive 1" })
        .evaluate((link: HTMLElement) => link.click());
      await page.waitForURL(/checkpoint=after_dive_1/);
      await openDeckDetails(page);
      await confirmed;
      const seen = page.getByRole("region", { name: "Seen" });
      await seen.getByRole("combobox").fill("seaho");
      await expect(seen.getByRole("option").first()).toBeVisible();
      await capture(page, "sightings-autocomplete", "light");
      await seen
        .getByRole("combobox", { name: staff("deskAssists.sightings.label") })
        .fill("two stingrays and a big grouper");
      const add = seen.getByRole("button", {
        name: staff("deskAssists.sightings.add"),
        exact: true,
      });
      await add.waitFor();
      await add.evaluate((button) => button.scrollIntoView({ block: "center" }));
      await page.mouse.move(0, 0);
      await capture(page, "assist-sightings", "light");
      await add.click();
      await expect(seen.getByRole("listitem").first()).toBeVisible();
      // Sighting writes supersede the roster proof. Keep the immediate save
      // assertion above, then photograph the persisted list and a live roster.
      const persisted = liveRosterConfirmation(page, {
        tripId: new URL(page.url()).pathname.split("/")[4],
        checkpoint: "after_dive_1",
      });
      await page.reload();
      await openDeckDetails(page);
      await persisted;
      await expect(seen.getByRole("listitem")).toHaveCount(1);
      await capture(page, "sightings-custom-saved", "light");

      // Free-text sightings stay out of AI facts. Give the recap a catalog fact.
      await seen.getByRole("combobox").fill("seaho");
      await seen.getByRole("option").first().click();
      await add.click();
      await expect(seen.getByRole("listitem")).toHaveCount(2);

      await page.goto(`/shop/${privateShop.slug}`);
      const recap = page
        .locator("details", { hasText: staff("closeout.recap.summaryHeading") })
        .first();
      await openIfClosed(recap);
      await recap.getByRole("button", { name: staff("deskAssists.draft"), exact: true }).click();
      await expect(recap.getByLabel(staff("trips.recapNote.heading"))).toHaveValue(/ at /);
      await page.mouse.move(0, 0);
      await capture(page, "assist-recap-line", "light");
    });
  });
});
