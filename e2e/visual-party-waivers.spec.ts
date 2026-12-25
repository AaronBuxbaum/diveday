import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { decodeQrDataUrl } from "./decode-qr";
import { factValue } from "./fact-values";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { seedFacts } from "./shop-facts";
import { addDiverFormPath } from "./trip-page-helpers";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard } from "./visual-harness";

const diver = diverTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use({ ...VISUAL_STEP_BOUNDS, screenshot: "off", trace: "off" });
const t = staffTranslator("en-US");
signedInAsOwner();

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });
    test.describe("staff", () => {
      test(`the party waiver queue shows each person's next step (${scheme})`, async ({
        page,
        request,
      }) => {
        const values = await seedFacts(request, ["troublePanels", "partyWaiverCapacity"]);
        const { tripId } = factValue(values, "partyWaiverCapacity");
        await page.goto(addDiverFormPath("blue-mantis", tripId));
        await expect(page.locator('[data-form-draft="new_diver"]')).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await page.getByRole("button", { name: t("divers.page.party.add") }).click();
        const child = page.getByRole("group", { name: "Person 2" });
        const childName = scheme === "light" ? "Sky Light" : "Sky Dark";
        await child.getByLabel(t("divers.page.fullNameLabel")).fill(childName);
        await child.getByLabel(/Under 18/).check();
        const leadName = scheme === "light" ? "Alex Light" : "Alex Dark";
        await page.getByLabel(t("divers.page.fullNameLabel")).first().fill(leadName);
        await expect(page.getByLabel(t("divers.page.fullNameLabel")).first()).toHaveValue(leadName);
        await page.getByRole("button", { name: t("trips.addDiver.addToTrip") }).click();
        await expect(page).toHaveURL(/\/party\/[0-9a-f-]{36}\/waivers\?reached=/);
        await expect(page.getByText(childName, { exact: true })).toBeVisible();
        // No QR is opened: the screenshot never contains a live bearer credential.
        await capture(page, "party-waiver-queue", scheme);
      });
      test(`held identity and medical follow-up in the party queue (${scheme})`, async ({
        page,
        browser,
        workerBaseURL,
        request,
      }) => {
        const values = await seedFacts(request, ["troublePanels", "partyWaiverCapacity"]);
        const { tripId } = factValue(values, "partyWaiverCapacity");
        await page.goto(addDiverFormPath("blue-mantis", tripId));
        await expect(page.locator('[data-form-draft="new_diver"]')).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await page.getByRole("button", { name: t("divers.page.party.add") }).click();
        await page
          .getByRole("group", { name: "Person 2" })
          .getByLabel(t("divers.page.fullNameLabel"))
          .fill("Zoe Bennet");
        const leadName = scheme === "light" ? "Avery Light" : "Avery Dark";
        await page.getByLabel(t("divers.page.fullNameLabel")).first().fill(leadName);
        await page.getByRole("button", { name: t("trips.addDiver.addToTrip") }).click();
        await expect(page.getByText(t("divers.page.partyOnFile"))).toBeVisible();
        await page.getByRole("radio", { name: /Use the record on file/ }).check();
        await expect(page.getByLabel(t("divers.page.fullNameLabel")).first()).toHaveValue(leadName);
        await expect(
          page.getByRole("group", { name: "Person 2" }).getByLabel(t("divers.page.fullNameLabel")),
        ).toHaveValue("Zoe Bennet");
        await expect(page.getByRole("radio", { name: /Use the record on file/ })).toBeChecked();
        await page.getByRole("button", { name: t("trips.addDiver.addToTrip") }).click();
        await expect(page).toHaveURL(/\/party\/[0-9a-f-]{36}\/waivers\?reached=/);
        await expect(page.getByText(t("trips.partyWaiverQueue.held"))).toBeVisible();
        await page.getByRole("button", { name: `Show waiver QR code for ${leadName}` }).click();
        const dialog = page.getByRole("dialog", { name: t("trips.partyWaiverQueue.title") });
        const src = await dialog.getByRole("img").getAttribute("src");
        const decoded = await decodeQrDataUrl(src);
        const phoneContext = await browser.newContext({
          baseURL: workerBaseURL,
          storageState: { cookies: [], origins: [] },
        });
        try {
          const phone = makeActivitySafe(await phoneContext.newPage());
          await phone.goto(new URL(decoded).pathname).catch(() => {
            throw new Error("waiver navigation failed");
          });
          await dialog.getByRole("button", { name: t("trips.partyWaiverQueue.close") }).click();
          await phone.getByLabel(diver("waiver.typeFullName")).fill(leadName);
          await phone.getByLabel(diver("waiver.agreementCheckbox")).check();
          const no = phone.getByRole("radio", { name: "No" });
          await expect(no).not.toHaveCount(0);
          for (const radio of await no.all()) await radio.check();
          await phone
            .locator("fieldset")
            .filter({ visible: true })
            .nth(2)
            .getByRole("radio", { name: "Yes" })
            .check();
          await phone.getByRole("button", { name: "Sign waiver" }).click();
          await expect(
            phone.getByRole("heading", { name: diver("capability.waiverReceived") }),
          ).toBeVisible();
          await page.reload();
          await expect(page.getByText(t("trips.partyWaiverQueue.medicalReview"))).toBeVisible();
          await expect(
            page.getByRole("link", { name: t("trips.partyWaiverQueue.confirmIdentity") }),
          ).toBeVisible();
          await expect(
            page.getByRole("link", { name: t("trips.partyWaiverQueue.reviewMedical") }),
          ).toBeVisible();
          // The QR is closed before capture, so no bearer credential enters an artifact.
          await capture(page, "party-waiver-held-medical", scheme);
        } finally {
          await phoneContext.close();
        }
      });
    });
  });
}
