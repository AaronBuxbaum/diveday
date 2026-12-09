import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, test } from "./fixtures";

const staff = staffTranslator("en-US");

/**
 * **Messages your divers get** (notifications-15): every message a diver can
 * receive, rendered by the real renderers, in either language. Nothing is sent.
 */
test("shows every diver message and switches it to Spanish", async ({ page, privateShop }) => {
  test.setTimeout(60_000);
  await page.goto(`/shop/${privateShop.slug}/settings/diver-messages`);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(
    staff("settings.diverMessages.title"),
  );
  await expect(
    main.getByRole("heading", { name: staff("settings.diverMessages.kind.trip_going") }),
  ).toBeVisible();

  await main.getByRole("link", { name: staff("settings.diverMessages.languages.es-ES") }).click();
  await expect(page).toHaveURL(/\?lang=es-ES$/);
  await expect(main.getByText(/condiciones/).first()).toBeVisible();
});
