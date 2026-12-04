import { and, eq, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { reviewReplies } from "@/db/schema/index";

/** The live reply under one review: what a test reads back after a write or a delete. */
export async function liveReviewReply(db: AppDb, shopId: string, reviewId: string) {
  const [reply] = await db
    .select({ body: reviewReplies.body, updatedAt: reviewReplies.updatedAt })
    .from(reviewReplies)
    .where(
      and(
        eq(reviewReplies.reviewId, reviewId),
        eq(reviewReplies.shopId, shopId),
        isNull(reviewReplies.deletedAt),
      ),
    )
    .limit(1);
  return reply ?? null;
}
