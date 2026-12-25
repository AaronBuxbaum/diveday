import { DEMO_RECAP_BOOKING_ID } from "../src/db/seed/identifiers";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { signRecapToken } from "../src/lib/after-the-dive/recap-links";
import { expect, signedInAsOwner, test } from "./fixtures";
import { daysFromNow } from "./helpers";
import { seedFacts } from "./shop-facts";
import { createTrip, tripPathByTitle } from "./trip-page-helpers";
import { SURFACE_TIMEOUT_MS } from "./visual-budgets";
import { capture, fitDiveSitePhotos, installVisualBuildGuard } from "./visual-harness";

installVisualBuildGuard();
signedInAsOwner();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
const t = staffTranslator("en-US");

test("recorded conservation action and its editor (light)", async ({ page }) => {
  const title = "Measured reef cleanup";
  await createTrip(page, {
    title,
    date: daysFromNow(-2),
    departsAt: "08:00",
    returnsAt: "12:00",
    capacity: 6,
  });
  const path = await tripPathByTitle(page, "blue-mantis", title, { daysOut: -2 });
  // The record is kept under Wrapped up's More, which its own hash opens.
  await page.goto(`${path}?phase=wrapped#conservation`);
  const more = page.locator("#wrapped-more");
  const add = page.locator("#conservation-add");
  await expect(more).toHaveAttribute("open", "");
  await expect(add).toHaveAttribute("data-hydrated", "true");
  await add.locator("summary").click();
  await expect(more).toHaveAttribute("open", "");
  await expect(add).toHaveAttribute("open", "");
  await add
    .getByRole("combobox", { name: t("trips.conservation.kind") })
    .selectOption("lionfish_count");
  await add.getByRole("spinbutton", { name: t("trips.conservation.quantity") }).fill("3");
  await add.getByRole("textbox", { name: t("trips.conservation.location") }).fill("Molasses Reef");
  await add
    .getByRole("textbox", { name: t("trips.conservation.note") })
    .fill("Lionfish collected under local rules.");
  await add.getByRole("button", { name: t("trips.conservation.add"), exact: true }).click();
  const item = page
    .locator("li")
    .filter({ hasText: "Lionfish collected under local rules." })
    .filter({ has: page.locator('details[id^="conservation-"]') });
  await expect(item).toHaveCount(1);
  await page.mouse.move(0, 0);
  await expect(
    page.getByRole("status").filter({ hasText: t("trips.conservation.saved") }),
  ).toBeHidden();
  await item.locator("summary").click();
  await capture(page, "conservation-editor", "light");
});

test("a diver recap names the recorded conservation facts (light)", async ({ page, request }) => {
  // The strip draws a 1024px photo into 263px and 174px boxes; 224 sits inside both bands (#4963).
  await fitDiveSitePhotos(page.context(), 224);
  await seedFacts(request, ["returnedConservationRecap"]);
  const d = diverTranslator("en-US");
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("region", { name: d("recap.conservation.heading") })).toBeVisible();
  await expect(
    page.getByText(d("recap.conservation.litter_kg", { quantity: "1.8" })),
  ).toBeVisible();
  await capture(page, "conservation-recap", "light");
});
