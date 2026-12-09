import { randomUUID } from "node:crypto";
import type { AppDb } from "@/db/client";
import { groupLists } from "@/db/schema";

/** A trip leader's group list whose trip day is `at`: its 30 days count from there. */
export async function groupListRetentionFixture({ db }: { db: AppDb }, at: Date) {
  const [row] = await db
    .insert(groupLists)
    .values({
      name: "Retention Reef Club",
      leaderName: "Maya Chen",
      leaderEmail: `${randomUUID()}@example.com`,
      locale: "en-US",
      tripDate: at.toISOString().slice(0, 10),
      timeZone: "UTC",
      place: "Key Largo",
    })
    .returning({ id: groupLists.id });
  if (!row) throw new Error("Group list fixture insert returned nothing");
  return row.id;
}
