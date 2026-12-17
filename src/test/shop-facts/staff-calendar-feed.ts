import type { AppDb } from "@/db/client";
import {
  issueCalendarFeed,
  listCalendarFeeds,
  revokeCalendarFeeds,
} from "@/features/crew-and-boats/calendar-sync";

export async function holdAStaffCalendarFeed(db: AppDb, shopId: string, personId: string) {
  const held = await listCalendarFeeds(db, { shopId, personId });
  if (held.length > 0) return;
  const issued = await issueCalendarFeed(db, { shopId, personId, scope: "assignments" });
  if (!issued) throw new Error("staffCalendarFeed: the actor is not this shop's staff");
}

export async function holdNoStaffCalendarFeed(db: AppDb, shopId: string, personId: string) {
  await revokeCalendarFeeds(db, { shopId, personId });
}
