import type { Page } from "@playwright/test";
import { DEMO_RECAP_BOOKING_ID } from "../src/db/seed/identifiers";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { signRecapToken } from "../src/lib/after-the-dive/recap-links";
import { expect, signedInAsOwner, test } from "./fixtures";
import { signInAsOwner } from "./helpers";
import { E2E_FROZEN_CLOCK } from "./servers";

const SEEDED_REVIEW = "Vis was unreal and the crew found us a turtle on the second tank.";

// Sentences come from the bundles by key, so a rewording does not break the walk.
const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

/**
 * The verified-review loop end to end (docs ADR 20260729-verified-diver-reviews):
 * a diver rates from their own recap link, staff moderate what carries words,
 * and only released reviews reach the public schedule.
 *
 * The staff half reads as a worklist: three groups, "Needs you" first, and
 * the group header is the only place a review's state is written (ADR
 * 20260827-people-not-lists, decision 3). So "is this review published?" is
 * asked here as "which group is it in?" — the pill it used to wear is gone, and
 * a row moving between groups is what a publish or a hide *is*.
 */

/**
 * Past a success toast's own auto-dismiss (`Toast`'s 4s `durationMs`). The
 * tests that watch a confirmation leave install the page clock first and jump
 * it forward, instead of spending four real seconds of a 15s budget on a timer
 * (CI annotated both at 80-91% of their budget, 2026-10-22). The mouse is moved
 * off first, because a toast holds its countdown while hovered.
 */
async function letToastExpire(page: Page) {
  await page.mouse.move(0, 0);
  await page.clock.fastForward(5_000);
}

/** One of the three groups, by the heading that names it. */
function group(page: Page, name: RegExp) {
  return page.getByRole("region", { name });
}

test("a diver's bare rating publishes straight away and reaches the public page", async ({
  page,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: diver("reviews.askHeading") })).toBeVisible();

  await page.getByRole("radio", { name: "5 out of 5 stars" }).check();
  await page.getByRole("button", { name: diver("reviews.submit") }).click();

  // No words to moderate, so it counts immediately.
  await expect(page.getByText(diver("reviews.savedPublished"))).toBeVisible();
  // Reloading shows the diver what they already said, rather than a blank form.
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByText("You rated this 5 out of 5.")).toBeVisible();

  await page.goto("/s/blue-mantis");
  await expect(page.getByRole("heading", { name: diver("reviews.sectionTitle") })).toBeVisible();
  // The aggregate is said once, in the shop's identity band — the shelf below
  // quotes divers and opens the archive (ADR
  // 20260827-clearwater-surface-language, decision 8).
  // The average and count are separate inline spans so each can carry its own
  // typography; assert the composed paragraph rather than a text node that
  // cannot cross those element boundaries. The hero counts every star given
  // ("N ratings"); the written ones are counted apart in the archive (UX
  // review 2026-10-10, item 17).
  const aggregate = page.locator("p").filter({
    hasText: /\d+(?:\.\d+)?\s*·\s*\d+ ratings?/,
  });
  await expect(aggregate).toHaveCount(1);
});

test.describe("as owner", () => {
  signedInAsOwner();

  test("staff previewing the public page from Reviews actually see the reviews", async ({
    page,
  }) => {
    // Staff preview the same full reviews archive a diver sees.
    await page.goto("/shop/blue-mantis/reviews");
    const previewPage = await Promise.all([
      page.waitForEvent("popup"),
      page.getByRole("link", { name: staff("trips.about.viewPublic") }).click(),
    ]).then(([popup]) => popup);
    await expect(previewPage).toHaveURL(/\/s\/blue-mantis\/reviews$/);
    await expect(
      previewPage.getByRole("heading", { name: diver("reviews.allTitle") }),
    ).toBeVisible();
  });
});

test("a review carrying words waits for staff, and publishing it puts it on the public page", async ({
  page,
}) => {
  const comment = "The crew found us a nurse shark under the ledge.";
  await page.clock.install({ time: E2E_FROZEN_CLOCK });
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await page.getByRole("radio", { name: "4 out of 5 stars" }).check();
  await page.getByLabel(diver("reviews.commentLabel")).fill(comment);
  await page.getByRole("button", { name: diver("reviews.submit") }).click();
  await expect(page.getByText(diver("reviews.savedPending"))).toBeVisible();

  // Unmoderated words are not on the shop's public page.
  await page.goto("/s/blue-mantis");
  await expect(page.getByText(comment)).toHaveCount(0);

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/reviews");
  const card = page.locator("li").filter({ hasText: comment }).filter({ visible: true });
  // The group says it is waiting; the row does not repeat it.
  await expect(
    group(page, /^Needs you/)
      .locator("li")
      .filter({ hasText: comment }),
  ).toHaveCount(1);
  await expect(card.getByText("Needs you")).toHaveCount(0);

  // **Neither of these taps throws the staffer back to the top of the list.**
  //
  // Every control here used to end in `revalidateAndRedirect(…, noticeUrl(…))`.
  // That is a soft navigation rather than a document reload, so the giveaway is
  // not a torn-down `window` — it is the two things `redirect()` does on the
  // way: it scrolls the destination to the top, and it puts the outcome on the
  // URL as `?notice=`. On a shop working down a weekend's queue that is one
  // jump to the top per review published, and the row you were reading moves
  // every time.
  //
  // So this scrolls to the bottom of the list first and asserts the viewport
  // stayed there. Nothing waits on a duration: the outcome text is the signal,
  // and the scroll offset is read only after it has rendered.
  await page.keyboard.press("End");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await card.scrollIntoViewIfNeeded();
  // Read **after** the row is scrolled into view: `scrollIntoViewIfNeeded` is
  // itself a scroll, so an offset captured before it is not where the page
  // stands when the tap lands. Captured here, the assertion can be equality —
  // which fails on a partial jump as well as on a reset to the top, where a
  // bare `> 0` would only have caught the reset.
  const scrolledTo = await page.evaluate(() => window.scrollY);
  expect(scrolledTo).toBeGreaterThan(0);

  await card.getByRole("button", { name: staff("reviews.publish") }).click();
  await expect(page.getByText(staff("reviews.notice.published"))).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolledTo);
  // And the outcome is not smuggled onto the URL either, which is the other
  // half of what the redirect used to do.
  await expect(page).toHaveURL(/\/shop\/blue-mantis\/reviews$/);

  // And it has moved groups: publishing is exactly that, on a page whose
  // groups carry the state.
  await expect(
    group(page, /^Published/)
      .locator("li")
      .filter({ hasText: comment }),
  ).toHaveCount(1);
  await expect(
    group(page, /^Needs you/)
      .locator("li")
      .filter({ hasText: comment }),
  ).toHaveCount(0);

  // Featuring a review is rare, so it waits behind the row's own disclosure
  // rather than standing on every published row.
  await expect(card.getByRole("button", { name: staff("reviews.markStandout") })).toHaveCount(0);
  await card.getByRole("button", { name: /^More for/ }).click();
  const standout = card.getByRole("button", { name: staff("reviews.markStandout") });
  await expect(standout).toBeVisible();
  // Read **after** the control is in view, for the same reason the publish tap
  // above is: reaching for a control that arrived with the disclosure is itself
  // a scroll, for a staffer as for Playwright. The claim is about what the act
  // does, not about what reaching for it does.
  await standout.scrollIntoViewIfNeeded();
  const scrolledToStandout = await page.evaluate(() => window.scrollY);
  expect(scrolledToStandout).toBeGreaterThan(0);
  await standout.click();
  await expect(page.getByText(staff("reviews.notice.standout"))).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolledToStandout);
  await letToastExpire(page);
  await expect(page.getByText(staff("reviews.notice.standout"))).toBeHidden();

  // Signed out again, the diver-facing schedule now carries it.
  await page.context().clearCookies();
  await page.goto("/s/blue-mantis");
  await expect(page.getByText(comment)).toBeVisible();
});

test.describe("as owner, reviews list", () => {
  signedInAsOwner();

  test("a published review can be taken back down, and leaves the public page with it", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/reviews");

    // Target a *written* published review specifically: hiding a bare rating
    // would make the "gone from the public page" assertion below vacuous, since
    // bare ratings are never listed there in the first place.
    const comment = SEEDED_REVIEW;
    const published = page.locator("li").filter({ hasText: comment }).filter({ visible: true });
    await expect(
      group(page, /^Published/)
        .locator("li")
        .filter({ hasText: comment }),
    ).toHaveCount(1);
    await expect(published.getByRole("button", { name: staff("reviews.hideConfirm") })).toHaveCount(
      0,
    );
    // Hiding states a case (ADR 20260813-review-moderation-has-a-floor): the
    // rare acts wait behind the row's own "⋯", and the act is recorded with whichever
    // reason the shop chose — the picker takes the list's place in the same
    // floating panel. Still no confirm dialog — it is one of DiveDay's
    // land-then-undo actions (docs/design/principles.md #7) and offers Undo
    // from a toast.
    await published.getByRole("button", { name: /^More for/ }).click();
    await published.getByRole("button", { name: staff("reviews.hide"), exact: true }).click();
    await expect(published.getByLabel(staff("reviews.hideNoteLabel"))).toHaveCount(0);
    await published.getByLabel(staff("reviews.hideReasonLabel")).selectOption("spam");
    await published.getByRole("button", { name: staff("reviews.hideConfirm") }).click();
    await expect(
      page.getByRole("status").getByText(staff("reviews.notice.hiddenToast")),
    ).toBeVisible();
    // The row leaves the Published group on the revalidate — no page bounce and
    // no badge, and the toast above is what says what happened.
    //
    // It does not appear in a Hidden group *on this page*: the moderated list
    // sorts every published review ahead of every hidden one so the two groups
    // cannot interleave across a page boundary (`listShopReviewsForStaff`), and
    // this shop has 82 published reviews, so the row it just hid is now on the
    // last page. That is why the toast has to outlive the row — it is the only
    // confirmation the staffer gets, and the only Undo.
    await expect(
      group(page, /^Published/)
        .locator("li")
        .filter({ hasText: comment }),
    ).toHaveCount(0);

    await page.context().clearCookies();
    await page.goto("/s/blue-mantis");
    await expect(page.getByText(comment)).toHaveCount(0);
  });

  test("a waiting review can be hidden with a recorded reason", async ({ page }) => {
    // No filter to reach for: the worklist leads the page, so a staffer opening
    // Reviews is already looking at everything waiting on them.
    await page.goto("/shop/blue-mantis/reviews");
    const waiting = group(page, /^Needs you/)
      .locator("li")
      .filter({ hasText: "A warm, patient crew and a brilliant final drift over the reef." })
      .filter({ visible: true });
    // Publish is the one act a waiting row is on the page for, and it is the
    // only one standing on the row; Hide waits behind the row's disclosure.
    await expect(waiting.getByRole("button", { name: staff("reviews.publish") })).toBeVisible();
    await expect(waiting.getByText(staff("reviews.hide"), { exact: true })).toHaveCount(0);
    await waiting.getByRole("button", { name: /^More for/ }).click();
    await expect(waiting.getByText(staff("reviews.hide"), { exact: true })).toBeVisible();
  });

  test("hiding a review can be undone from the toast", async ({ page }) => {
    await page.goto("/shop/blue-mantis/reviews");

    const comment = SEEDED_REVIEW;
    const published = page.locator("li").filter({ hasText: comment }).filter({ visible: true });
    await published.getByRole("button", { name: /^More for/ }).click();
    await published.getByRole("button", { name: staff("reviews.hide"), exact: true }).click();
    await published.getByLabel(staff("reviews.hideReasonLabel")).selectOption("wrong_subject");
    await published.getByRole("button", { name: staff("reviews.hideConfirm") }).click();
    const toast = page.getByRole("status");
    await expect(toast.getByText(staff("reviews.notice.hiddenToast"))).toBeVisible();

    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText(staff("reviews.notice.published"))).toBeVisible();
    // Back in the Published group, which is the only place this page writes
    // that word — asked of the group rather than of the row, because the row
    // deliberately says nothing about its own state.
    await expect(
      group(page, /^Published/)
        .locator("li")
        .filter({ hasText: comment }),
    ).toHaveCount(1);

    await page.context().clearCookies();
    await page.goto("/s/blue-mantis");
    await expect(page.getByText(comment)).toBeVisible();
  });
});

test("a weekend's held reviews can be cleared in one pass, not one button at a time", async ({
  page,
}) => {
  // Two reviews waiting: the seeded one, plus one this diver leaves now.
  const comment = "Second tank was the best dive of the trip.";
  await page.clock.install({ time: E2E_FROZEN_CLOCK });
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await page.getByRole("radio", { name: "5 out of 5 stars" }).check();
  await page.getByLabel(diver("reviews.commentLabel")).fill(comment);
  await page.getByRole("button", { name: diver("reviews.submit") }).click();

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/reviews");
  // **No selection to make.** The tick boxes retired with the filter chips: the
  // waiting group *is* the selection, and its header carries the one act that
  // clears it (ADR 20260827-people-not-lists, decision 3). "Publish both" at
  // two, "Publish all N" above that.
  const waitingGroup = group(page, /^Needs you/);
  const waitingRows = waitingGroup.locator("li");
  await expect(waitingRows.first()).toBeVisible();
  const count = await waitingRows.count();
  expect(count).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("checkbox")).toHaveCount(0);

  const clearAll = page.getByRole("button", {
    name: count === 2 ? "Publish both" : `Publish all ${count}`,
  });
  await clearAll.click();

  await expect(
    page.getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") }),
  ).toBeVisible();
  const outcome = page.getByText(staff("reviews.notice.publishedMany", { count }));
  await expect(outcome).toBeVisible();
  // Nothing is waiting any more, so the group and the act it carried are both
  // gone — which is exactly the case that used to swallow this sentence whole.
  await expect(waitingGroup).toHaveCount(0);
  // And what it released is on screen underneath, in the group that now owns it.
  await expect(
    group(page, /^Published/)
      .locator("li")
      .filter({ hasText: comment }),
  ).toHaveCount(1);

  // The success confirmation is ephemeral. Its disappearance leaves the
  // published result in the list as the durable record of the action.
  await letToastExpire(page);
  await expect(outcome).toBeHidden();
  await expect(
    group(page, /^Published/)
      .locator("li")
      .filter({ hasText: comment }),
  ).toHaveCount(1);

  await page.context().clearCookies();
  await page.goto("/s/blue-mantis");
  await expect(page.getByText(comment)).toBeVisible();
});

test.describe("as owner, the worklist leads", () => {
  signedInAsOwner();

  /**
   * The page's shape, pinned: the work comes first, and the record is quiet
   * beneath it (ADR 20260827-people-not-lists, decision 3).
   */
  test("puts what is waiting above what is already published", async ({ page }) => {
    await page.goto("/shop/blue-mantis/reviews");
    const waitingEl = await group(page, /^Needs you/).elementHandle();
    const publishedEl = await group(page, /^Published/).elementHandle();
    const order = await page.evaluate(
      (nodes) => {
        const [waitingNode, publishedNode] = nodes;
        const top = (node: Element) => node.getBoundingClientRect().top + window.scrollY;
        return { waitingTop: top(waitingNode), publishedTop: top(publishedNode) };
      },
      [waitingEl, publishedEl],
    );
    expect(order.waitingTop).toBeLessThan(order.publishedTop);
  });

  /**
   * **One aggregate rendering.** Four stat tiles said the rating, the published
   * count, the waiting count and the hidden count above a queue that then said
   * three of the four again. The counts moved into the group labels that own
   * them, and the rating is one line under the title — said once.
   */
  test("says how the shop is rated exactly once", async ({ page }) => {
    await page.goto("/shop/blue-mantis/reviews");
    await page
      .getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") })
      .waitFor();
    await expect(page.getByText(/average across \d+ published review/)).toHaveCount(1);
    // The tiles, and the region that grouped them, are gone.
    await expect(page.getByRole("region", { name: "Rating overview" })).toHaveCount(0);
    await expect(page.getByText("Public rating")).toHaveCount(0);
    // And so is the filter row: the groups are the filter.
    await expect(page.getByRole("link", { name: diver("reviews.allTitle") })).toHaveCount(0);
  });

  test("a published review carries no state pill — its group says so", async ({ page }) => {
    await page.goto("/shop/blue-mantis/reviews");
    const comment = SEEDED_REVIEW;
    const published = page.locator("li").filter({ hasText: comment }).filter({ visible: true });
    await expect(published.getByText("Published", { exact: true })).toHaveCount(0);
    await expect(
      group(page, /^Published/)
        .locator("li")
        .filter({ hasText: comment }),
    ).toHaveCount(1);
    // Hide is a rare act behind the row's own disclosure now, not a link
    // standing on every published row.
    await published.getByRole("button", { name: /^More for/ }).click();
    await expect(published.getByText(staff("reviews.hide"), { exact: true })).toBeVisible();
  });
});

test("the public schedule publishes the shop's rating as structured data", async ({ page }) => {
  await page.goto("/s/blue-mantis");
  // No `.filter({ visible: true })`: a <script> tag has no rendered box and is
  // never "visible" per Playwright's definition, so the filter would match
  // zero elements and break this assertion outright.
  const graph = await page.locator('script[type="application/ld+json"]').first().textContent();
  const parsed = JSON.parse(graph ?? "{}");
  const first = parsed.itemListElement?.[0]?.item;
  expect(first["@type"]).toBe("Event");
  expect(first.organizer.aggregateRating.ratingValue).toBeGreaterThan(0);
  // Only what an anonymous visitor already sees — never a diver's identity.
  expect(graph).not.toContain("@demo.invalid>");
  expect(graph?.toLowerCase()).not.toContain("bookingid");
});

test("the public schedule publishes its published reviews as Review objects", async ({ page }) => {
  await page.goto("/s/blue-mantis");
  // No `.filter({ visible: true })`: see the same-selector comment above — a
  // <script> tag is never "visible", so the filter would zero out the match.
  const graph = await page.locator('script[type="application/ld+json"]').first().textContent();
  const parsed = JSON.parse(graph ?? "{}");
  const reviews = parsed.review;
  expect(Array.isArray(reviews)).toBe(true);
  expect(reviews.length).toBeGreaterThan(0);
  const [firstReview] = reviews;
  expect(firstReview["@type"]).toBe("Review");
  expect(firstReview.author["@type"]).toBe("Person");
  expect(typeof firstReview.author.name).toBe("string");
  expect(firstReview.reviewRating["@type"]).toBe("Rating");
  expect(typeof firstReview.reviewBody).toBe("string");
  expect(typeof firstReview.datePublished).toBe("string");
  // Never threaded into a per-trip Event's organizer — only the page's own
  // top-level graph carries the shop's full review list.
  const firstTripOrganizer = parsed.itemListElement?.[0]?.item?.organizer;
  expect(firstTripOrganizer?.review).toBeUndefined();
});

test("the public review count opens all reviews without trip names", async ({ page }) => {
  await page.goto("/s/blue-mantis");
  const reviewsLink = page.getByRole("link", { name: /reviews$/i });
  await expect(reviewsLink).toHaveAttribute("href", "/s/blue-mantis/reviews");
  await reviewsLink.click();

  const heading = page.getByRole("heading", { level: 1, name: diver("reviews.allTitle") });
  await expect(heading).toBeVisible();
  // The archive joins the display scale, and keeps the aggregate to the count;
  // the hero owns the average-plus-count line (ADR
  // 20260827-clearwater-surface-language, decision 8).
  await expect(heading).toHaveClass(/text-\[min\(2\.5rem,12vw\)\]/);
  // Every star given, then the written ones (UX review 2026-10-10, item 17).
  await expect(page.getByText(/^\d+ ratings · \d+ reviews$/)).toHaveCount(1);
  await expect(page.getByText(diver("reviews.allDescription"))).toHaveCount(0);
  await expect(page.getByText("Two-Tank Reef — Molasses & French")).toHaveCount(0);
  await expect(page.getByText(SEEDED_REVIEW)).toBeVisible();
});

test("the embed widget emits no structured data — the standalone page is canonical", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis/embed/calendar");
  // No `.filter({ visible: true })`: a <script> tag is never "visible" per
  // Playwright's definition, so the filter would always report count 0 —
  // asserting the wrong thing for the right-looking reason.
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
});
