import { diverTranslator } from "../src/i18n/messages";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import { seedFacts } from "./shop-facts";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, capturePrint, installVisualBuildGuard } from "./visual-harness";

/**
 * A trip leader's group list: the start page, a diver's answers, the
 * leader's page and the boat's list, plus the boat's list on paper. Light
 * only: nothing here is about colour.
 */
installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);
const copy = diverTranslator("en-US");

test.describe("light mode", () => {
  test.use({ colorScheme: "light", storageState: { cookies: [], origins: [] } });

  test("the group list start page", async ({ page }) => {
    await page.goto("/groups");
    await expect(page.getByRole("heading", { name: copy("groupList.start.title") })).toBeVisible();
    await capture(page, "group-list-start", "light");
  });

  test("the group list pages", async ({ page, request }) => {
    const { leaderPath, diverPath, boatPath } = factValue(
      await seedFacts(request, [
        { name: "groupListScene", leaderEmail: "maya.visual@example.com", daysOut: 10 },
      ]),
      "groupListScene",
    );

    await page.goto(diverPath);
    await expect(page.getByLabel(copy("groupList.answers.cardAgency"))).toBeVisible();
    await capture(page, "group-list-diver-answers", "light");

    await page.goto(leaderPath);
    await expect(page.getByTestId("group-diver-row")).toHaveCount(3);
    await capture(page, "group-list-leader", "light");

    await page.goto(boatPath);
    await expect(page.getByTestId("boat-diver-row")).toHaveCount(3);
    await capture(page, "group-list-boat", "light");
    await capturePrint(page, "group-list-boat");
  });
});
