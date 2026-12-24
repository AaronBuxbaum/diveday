import { diverTranslator } from "../src/i18n/messages";
import { saveCardAtCheckIn } from "./card-at-checkin-helpers";
import { expect, test } from "./fixtures";

const diver = diverTranslator("en-US");

test("a certified diver without a number leaves card verification with the shop", async ({
  page,
}) => {
  const step = await saveCardAtCheckIn(page);
  await expect(step.getByText(diver("ready.certHeading"), { exact: true })).toBeVisible();
  await expect(step.getByText("Your turn", { exact: true })).toHaveCount(0);
});
