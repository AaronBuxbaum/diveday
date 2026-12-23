import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { asText } from "@/db/platform/sql-values";
import { shopBackupDeliveryClaims } from "@/db/schema/index";

/** Insert a single claim keyed by its shop and period, returning the prune arm's composite identity. */
export async function writeBackupDeliveryClaimFixture(
  db: AppDb,
  shopId: string,
  completedAt: Date,
  n: 0 | 1,
): Promise<string> {
  const [row] = await db
    .insert(shopBackupDeliveryClaims)
    .values({
      shopId,
      periodKey: `retention-fixture-${n}-${randomUUID()}`,
      attemptNumber: 1,
      completedAt,
    })
    .returning({
      id: sql`${shopBackupDeliveryClaims.shopId}::text || ':' || ${shopBackupDeliveryClaims.periodKey}`.mapWith(
        asText,
      ),
    });
  if (!row) throw new Error("backup claim fixture insert returned nothing");
  return row.id;
}
