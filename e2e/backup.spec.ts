import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";

const uploadUnauthorizedCopy = staffTranslator("en-US")("backup.deliveryError.upload_unauthorized");
const endpointPrivateHostCopy = staffTranslator("en-US")("backup.notice.endpoint-private-host");
const testFailedUnreachableCopy = staffTranslator("en-US")("backup.notice.test-failed", {
  reason: staffTranslator("en-US")("backup.deliveryError.network_unreachable"),
});

const exportNotAuthorizedCopy = staffTranslator("en-US")("shared.refusal.exportNotAuthorized");

/**
 * The Backups page of Your data (docs ADR 20260806-one-data-out-surface, tabs
 * since issue #2813): scheduled delivery lives at `/settings/backups`,
 * beside the download it schedules and behind the identical gate.
 */
const BACKUP_SETTINGS = "/shop/blue-mantis/settings/backups";
const backupSettingsFor = (shopSlug: string) => `/shop/${shopSlug}/settings/backups`;

/**
 * The shop-owned backup settings surface (docs ADR
 * 20260804-shop-owned-backup-export): destination form, on-demand test
 * delivery, and the delivery history.
 *
 * The seed ships blue-mantis already configured with six weekly deliveries
 * (one failed) and a manual proof run, so the read-only assertions run against
 * that. The destination endpoint used by the mutating tests is a
 * reserved-TLD host that can never resolve, so a triggered delivery fails
 * fast with a *recorded* failure row — which is exactly the failure-path
 * behavior under test; the upload happy path is pinned by unit tests against
 * an injected fetch (src/features/records/backup-export/run-backup.test.ts), since
 * the fleet blocks external HTTP on purpose.
 *
 * **The mutating tests take a shop of their own** (`privateShop`, ADR
 * 20260815-per-test-private-shops), because a destination and its deliveries
 * are the two clearest members of the reset's leak set: `resetDemoSchedule`
 * restores blue-mantis's schedule but never its `shop_backup_destinations` /
 * `shop_backup_deliveries` rows, which are seeded by the *stable* half
 * (`seedBackup`). Writing them here used to overwrite the seeded destination
 * for the rest of the worker — poisoning this file's own "shows the seeded
 * destination" test, and hitting `e2e/visual-staff-settings.spec.ts`'s data-export capture
 * with a strict-mode violation on two "Failed" cells where the seed ships one.
 */

const DESTINATION = {
  endpoint: "https://backups.blue-mantis-e2e.example",
  region: "auto",
  bucket: "blue-mantis-owned-bucket",
  prefix: "diveday",
  accessKeyId: "AKIA-E2E-BACKUP",
  secret: "e2e-secret-access-key-value",
};

async function saveDestination(page: Page, shopSlug: string) {
  await page.goto(backupSettingsFor(shopSlug));
  await page.getByRole("textbox", { name: "Endpoint" }).fill(DESTINATION.endpoint);
  await page.getByRole("textbox", { name: "Region" }).fill(DESTINATION.region);
  await page.getByRole("textbox", { name: "Bucket", exact: true }).fill(DESTINATION.bucket);
  await page.getByRole("textbox", { name: "Folder prefix" }).fill(DESTINATION.prefix);
  await page.getByRole("textbox", { name: "Access key ID" }).fill(DESTINATION.accessKeyId);
  await page.getByLabel("Secret access key").fill(DESTINATION.secret);
  await page.getByRole("button", { name: "Save destination" }).click();
  await expect(page.getByText("Backup destination saved")).toBeVisible();
}

test.describe("backup settings", () => {
  signedInAsOwner();

  test("one place: the bundle you would download, and the copy that keeps happening", async ({
    page,
  }) => {
    // Both answer "how do I get my data out?" and are neighboring pages in
    // the Settings rail.
    await page.goto("/shop/blue-mantis/settings/export");
    await expect(page.getByRole("heading", { level: 1, name: "Export" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download export" })).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "What’s in the bundle" }),
    ).toBeVisible();

    const rail = page.getByRole("navigation", { name: "Settings sections" });
    await rail.getByRole("link", { name: "Backups" }).click();
    await expect(page).toHaveURL("/shop/blue-mantis/settings/backups");
    await expect(page.getByRole("heading", { level: 1, name: "Backups" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Backups" })).toBeVisible();
  });

  test("shows the seeded destination and its delivery history, failures named", async ({
    page,
  }) => {
    await page.goto(BACKUP_SETTINGS);

    await expect(page.getByRole("heading", { name: "Backups are set up" })).toBeVisible();
    await page.getByText("Destination details", { exact: true }).click();
    await expect(page.locator('input[name="endpoint"]')).toHaveValue(
      "https://backups.blue-mantis.example",
    );
    await expect(page.locator('input[name="accessKeyId"]')).toHaveValue("BMKEYIDDEMO0001");

    // The history table: successes with their object keys and sizes, and the
    // seeded bad week named by reason, not swallowed.
    await expect(page.getByRole("heading", { name: "Delivery history" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Delivered" }).first()).toBeVisible();
    await expect(page.getByRole("cell", { name: "Failed" })).toBeVisible();
    await expect(page.getByText(uploadUnauthorizedCopy)).toBeVisible();
  });

  test("refuses a destination pointing at a private address, with the reason", async ({ page }) => {
    await page.goto(BACKUP_SETTINGS);
    await page.getByText("Destination details", { exact: true }).click();
    await page.getByRole("textbox", { name: "Endpoint" }).fill("https://169.254.169.254");
    await page.getByRole("textbox", { name: "Region" }).fill("auto");
    await page.getByRole("textbox", { name: "Bucket", exact: true }).fill("bucket");
    await page.getByRole("textbox", { name: "Access key ID" }).fill("AKIA");
    await page.getByLabel("Secret access key").fill("secret");
    await page.getByRole("button", { name: "Save destination" }).click();

    await expect(page.getByText(endpointPrivateHostCopy, { exact: false })).toBeVisible();
  });
});

/**
 * The half that writes. Each of these takes its own freshly seeded shop
 * (`privateShop`) rather than blue-mantis, so the destination it saves and the
 * failed deliveries it records belong to a shop nothing else will ever read.
 *
 * A minted shop starts with no destination at all — `seedBackup` runs only for
 * the canonical demo — which is exactly the state each of these tests wants:
 * they save their own first thing.
 *
 * No `signedInAsOwner()` here on purpose: the fixture signs the page in as the
 * minted shop's own owner, and a blue-mantis session in the same context would
 * race it for the cookie.
 */
test.describe("backup settings, writing to a shop of the test's own", () => {
  test("saving a destination never echoes the secret back", async ({ page, privateShop }) => {
    // The mint and the live sign-in the fixture pays for are inside this
    // test's own budget, so the default 15s no longer covers the flow after
    // them. Same aggregate-cost reasoning as every other multi-leg spec here.
    test.setTimeout(60_000);
    await saveDestination(page, privateShop.slug);

    // The form is back, pointed at the new destination — with the secret
    // field empty and the plaintext nowhere in the served document.
    await expect(page.getByRole("textbox", { name: "Bucket", exact: true })).toHaveValue(
      DESTINATION.bucket,
    );
    await expect(page.getByLabel("Secret access key")).toHaveValue("");
    expect(await page.content()).not.toContain(DESTINATION.secret);
    await expect(
      page.getByText("Leave blank to keep the current key", { exact: false }),
    ).toBeVisible();

    // A new credential is unproven until a delivery lands.
    await expect(page.getByText("Not proven yet")).toBeVisible();
  });

  test("a test delivery that cannot reach the bucket becomes a recorded failure row", async ({
    page,
    privateShop,
  }) => {
    test.setTimeout(60_000);
    await saveDestination(page, privateShop.slug);

    await page.getByRole("button", { name: "Run a test delivery now" }).click();

    // The action ran a real delivery attempt: refused by DNS, recorded, and
    // explained — never a crash, never a silent success.
    await expect(page.getByText(testFailedUnreachableCopy)).toBeVisible();
    const historyRow = page.getByRole("row").filter({ hasText: "Test" }).first();
    await expect(historyRow.getByRole("cell", { name: "Failed" })).toBeVisible();
    await expect(historyRow.getByText("The endpoint couldn’t be reached.")).toBeVisible();
  });

  test("leaving the secret blank keeps the stored credential instead of erasing it", async ({
    page,
    privateShop,
  }) => {
    test.setTimeout(60_000);
    await saveDestination(page, privateShop.slug);

    // Re-save with a changed bucket and no secret.
    await page.getByRole("textbox", { name: "Bucket", exact: true }).fill("renamed-bucket");
    await page.getByRole("button", { name: "Save destination" }).click();
    await expect(page.getByText("Backup destination saved")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Bucket", exact: true })).toHaveValue(
      "renamed-bucket",
    );

    // A test run still gets far enough to attempt the upload — meaning the
    // stored secret opened fine. (An erased credential would report the
    // stored key as unreadable instead.)
    await page.getByRole("button", { name: "Run a test delivery now" }).click();
    await expect(page.getByText(testFailedUnreachableCopy)).toBeVisible();
  });
});

test.describe("backup settings authorization", () => {
  // A captain runs the boat but does not hold the shop's data hostage-proofing.
  signedInAs("captain");

  test("a captain is bounced with an explanation, not a blank page", async ({ page }) => {
    await page.goto(BACKUP_SETTINGS);

    // One surface, one gate: the merged page refuses with the export notice
    // (`export_not_authorized`). `backup_not_authorized` is still what the
    // three backup server actions redirect with — hiding is not a gate, and
    // those are reachable without the page (settings/export/actions.ts).
    await expect(page.getByText(exportNotAuthorizedCopy)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Delivery history" })).toHaveCount(0);
  });

  test("and is not offered the door from the settings index", async ({ page }) => {
    await page.goto("/shop/blue-mantis/settings");

    await expect(
      page.getByRole("main").getByRole("link", { name: "Backups", exact: true }),
    ).toHaveCount(0);
  });
});
