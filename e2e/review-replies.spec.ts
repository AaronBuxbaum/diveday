import { DEMO_RECAP_BOOKING_ID } from "../src/db/seed/identifiers";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { signRecapToken } from "../src/lib/after-the-dive/recap-links";
import { expect, test } from "./fixtures";
import { signInAsOwner } from "./helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const savedPendingCopy = diverTranslator("en-US")("reviews.savedPending");

/**
 * **The shop answers a review in public** (batch 4, K2): an owner writes one
 * short reply under a published review, it shows under the review on the
 * shop's public pages signed with the shop's name, and deleting it takes it
 * down again. Escaping, the length limit and the owner/manager gate are unit
 * tested (`src/components/ShopReviews.test.tsx`, `src/features/after-the-dive/review-replies.test.ts`,
 * `actions.authz.test.ts`); this is the loop a shop runs.
 */

test("an owner replies under a published review, and the reply reaches the public page", async ({
  page,
}) => {
  const comment = "Calm water and a turtle at the second stop.";
  const reply = "Thank you! Come back for the night dive.";

  // A diver's review with words, published by staff, so it leads every list.
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await page.getByRole("radio", { name: "5 out of 5 stars" }).check();
  await page.getByLabel(diver("reviews.commentLabel")).fill(comment);
  await page.getByRole("button", { name: diver("reviews.submit") }).click();
  await expect(page.getByText(savedPendingCopy)).toBeVisible();

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/reviews");
  const waiting = page.getByRole("region", { name: /^Needs you/ });
  await waiting
    .locator("li")
    .filter({ hasText: comment })
    .getByRole("button", { name: staff("reviews.publish") })
    .click();
  await expect(page.getByText(staff("reviews.notice.published"))).toBeVisible();

  const row = page
    .getByRole("region", { name: /^Published/ })
    .locator("li")
    .filter({ hasText: comment });
  await row.getByRole("button", { name: staff("reviews.reply.open") }).click();
  await row.getByLabel(staff("reviews.reply.fieldLabel")).fill(reply);
  await row.getByRole("button", { name: staff("reviews.reply.save") }).click();
  await expect(row.getByText(staff("reviews.reply.replied"))).toBeVisible();
  await expect(row.getByText(/^Reply from /)).toBeVisible();
  await expect(row.getByText(reply)).toBeVisible();

  // Under the review on the public archive, signed with the shop's name.
  await page.goto("/s/blue-mantis/reviews");
  const publicReview = page.locator("li").filter({ hasText: comment });
  await expect(publicReview.locator("[data-review-reply]")).toContainText(/^Reply from /);
  await expect(publicReview.locator("[data-review-reply]")).toContainText(reply);

  // Deleted, it is gone from the public page as well.
  await page.goto("/shop/blue-mantis/reviews");
  await row.getByRole("button", { name: staff("reviews.reply.delete"), exact: true }).click();
  await row.getByRole("button", { name: staff("reviews.reply.deleteConfirm") }).click();
  await expect(row.getByText(staff("reviews.reply.deleted"))).toBeVisible();
  await page.goto("/s/blue-mantis/reviews");
  await expect(publicReview).toHaveCount(1);
  await expect(publicReview.locator("[data-review-reply]")).toHaveCount(0);
});
