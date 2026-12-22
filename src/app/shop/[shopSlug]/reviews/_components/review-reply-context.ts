import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";

/** What each review row needs to show the shop's reply, and to write one. */
export type ReviewReplyContext = { canReply: boolean; shopName: string };

/** **Who may answer a review in public**. */
export async function reviewReplyContext(
  db: AppDb,
  shop: { id: string; name: string },
  personId: string,
): Promise<ReviewReplyContext> {
  return {
    canReply: await canPerson(db, shop.id, personId, "replyToReviews"),
    shopName: shop.name,
  };
}
