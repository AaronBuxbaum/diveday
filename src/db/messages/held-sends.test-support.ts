import type { AppDb } from "@/db/client";
import { nowDate } from "@/lib/time/clock";
import {
  claimRow,
  dueHeldIds,
  type HeldSendRow,
  settleHeldSend,
  settleInterruptedHeldSends,
  toRow,
} from "./held-sends";

/**
 * Test fixture: settle every
 * claim that lapsed as interrupted, then claim every held row whose hold has
 * drained. Each row is claimed by its own compare-and-swap, so a client
 * releasing the same row at the same moment sends it or this does, never both.
 */
export async function claimDueHeldSends(db: AppDb, now = nowDate()): Promise<HeldSendRow[]> {
  await settleInterruptedHeldSends(db, now);
  const claimed: HeldSendRow[] = [];
  for (const { shopId, id } of await dueHeldIds(db, now)) {
    const [row] = await claimRow(db, shopId, id);
    if (!row) continue;
    const readable = toRow(row);
    if (readable) claimed.push(readable);
    // A payload this release cannot read (one the release before it held) is
    // settled on its own and never costs the other due rows their send
    // (minor 2).
    else await settleHeldSend(db, row, "failed", "held_intent_unreadable");
  }
  return claimed;
}
