import { desc, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { tripReviews } from "@/db/schema/index";
import { REVIEW_THEMES_FEATURE } from "@/features/after-the-dive/review-themes";
import { recordAssistResult } from "@/features/ai/assist-results";
import { readReviewThemes, themesMonth } from "@/features/ai/review-assists";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext({ history: true });
const now = new Date("2026-10-19T12:00:00.000Z");

async function themesStoredAs(value: unknown) {
  await recordAssistResult(ctx.db, {
    shopId: ctx.shop.id,
    feature: REVIEW_THEMES_FEATURE,
    subjectKey: themesMonth(now),
    value,
    inputDigest: "digest",
  });
  return readReviewThemes(ctx.db, ctx.shop.id, now);
}

it("shows the themes that are whole and skips the ones that are not", async () => {
  const rows = await ctx.db
    .select({ id: tripReviews.id })
    .from(tripReviews)
    .where(eq(tripReviews.shopId, ctx.shop.id))
    .orderBy(desc(tripReviews.id))
    .limit(2);
  const ids = rows.map((row) => row.id);
  expect(ids).toHaveLength(2);
  for (const id of ids) {
    await ctx.db
      .update(tripReviews)
      .set({ isPublished: true, publishedAt: now, comment: "Great briefing" })
      .where(eq(tripReviews.id, id));
  }

  const shown = await themesStoredAs({
    themes: [
      null,
      { title: 7, reviewIds: ids },
      { title: "No reviews" },
      { title: "Briefings", reviewIds: [12, ...ids] },
    ],
  });

  expect(shown).toEqual([
    { title: "Briefings", quotes: ids.map((id) => ({ id, comment: "Great briefing" })) },
  ]);
});

it.each(["themes", { themes: "Briefings" }, {}])("shows nothing for %j", async (value) => {
  expect(await themesStoredAs(value)).toEqual([]);
});
