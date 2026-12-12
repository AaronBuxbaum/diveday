import { and, eq, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { waiverRecords } from "@/db/schema/index";
import { supersedeLiveWaivers } from "@/db/waivers/waiver-records";

export async function takeBackEveryLiveRelease(
  db: AppDb,
  shopId: string,
  personId: string,
  now: Date,
): Promise<void> {
  const live = await db
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        isNull(waiverRecords.supersededAt),
      ),
    );
  if (live.length === 0) return;
  await supersedeLiveWaivers(
    db,
    { shopId, personId, recordIds: live.map((record) => record.id) },
    now,
  );
}
