import { redirect } from "next/navigation";
import { canPersonReadPrivateRecapPulse } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { listOpenRecapPulses } from "@/features/after-the-dive/recap";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * **Who on the crew may read the private pulses** (the reasoning on `canReadPrivateRecapPulse` in
 * src/lib/accounts/authz.ts).
 */
export async function pulseReaderOrInbox(
  db: AppDb,
  shop: { id: string; slug: string; reviewsEnabled: boolean },
  personId: string,
): Promise<boolean> {
  const canReadPulses = await canPersonReadPrivateRecapPulse(db, shop.id, personId);
  if (
    !shop.reviewsEnabled &&
    (!canReadPulses || (await listOpenRecapPulses(db, shop.id)).length === 0)
  ) {
    redirect(shopPath(shop.slug, "inbox"));
  }
  return canReadPulses;
}
