import { DEMO_TODAY_TRIP_ID } from "../src/db/seed/identifiers";
import { staffTranslator } from "../src/i18n/staff-messages";
import { deckReceipt, focusReceiptSoItStays } from "./deck-receipt";
import { expect, signedInAsOwner, test } from "./fixtures";
import { holdClientChunk } from "./hold-client-chunk";

const t = staffTranslator("en-US");
signedInAsOwner();
test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });

test("the roll call offers no tap until its code arrives, then records the first one", async ({
  page,
}) => {
  const chunk = await holdClientChunk(page, "data-deck-screen");
  await page.goto(
    `/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest?checkpoint=after_dive_1`,
    { waitUntil: "commit" },
  );
  await chunk.requested;
  const deck = page.locator("#deck-flow");
  const find = deck.getByRole("button", { name: t("manifest.deck.find"), exact: true });
  const start = deck.getByRole("button", { name: t("manifest.deck.start"), exact: true });
  await expect(start).toBeVisible();
  await expect(start).toBeDisabled();
  await expect(find).toBeDisabled();
  await expect(start).toHaveCSS("opacity", "0.7");

  chunk.release();
  await expect(start).toBeEnabled();
  await expect(start).toHaveCSS("opacity", "1");
  await find.click();
  await deck.locator("ul").getByRole("button", { name: "Tom Okafor", exact: true }).click();
  await deck
    .getByRole("button", { name: t("manifest.deck.record", { name: "Tom Okafor" }), exact: true })
    .click();
  await focusReceiptSoItStays(page);
  await expect(deckReceipt(page, "Tom Okafor")).toBeVisible();
  await expect(page.getByText(/^1 of \d+ people accounted for$/)).toBeVisible();
});
