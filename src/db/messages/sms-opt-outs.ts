import { and, eq, inArray, lt } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { smsOptOuts } from "@/db/schema";
import type { PlainTextProvider } from "@/lib/messages/notifications";

/**
 * The STOP list for DiveDay's texting number (ADR 20261007-sms-stop-and-help).
 * One list for the platform, because every shop's texts leave from one number:
 * see the `sms_opt_outs` docblock in `schema.ts`.
 */

/**
 * Record a STOP (`optedOut` true) or START (false) that the diver sent at
 * `keywordAt`. A reply older than the one already recorded is ignored, so a
 * redelivered or late START never undoes a newer STOP.
 */
// no-shop-ok: a phone's STOP belongs to the person at every shop, and the row names no shop
export async function recordSmsKeyword(
  db: AppDb,
  input: { phone: string; optedOut: boolean; keywordAt: Date },
) {
  await db
    .insert(smsOptOuts)
    .values(input)
    .onConflictDoUpdate({
      target: smsOptOuts.phone,
      set: { optedOut: input.optedOut, keywordAt: input.keywordAt },
      setWhere: lt(smsOptOuts.keywordAt, input.keywordAt),
    });
}

// no-shop-ok: a phone's STOP belongs to the person at every shop, and the row names no shop
export async function isSmsOptedOut(db: DbExecutor, phone: string): Promise<boolean> {
  const rows = await db
    .select({ phone: smsOptOuts.phone })
    .from(smsOptOuts)
    .where(and(eq(smsOptOuts.phone, phone), eq(smsOptOuts.optedOut, true)))
    .limit(1);
  return rows.length > 0;
}

/**
 * Which of these numbers are on the STOP list, in one read. For a caller that
 * would otherwise mint something for a text the wrapper below will refuse.
 */
// no-shop-ok: a phone's STOP belongs to the person at every shop, and the row names no shop
export async function optedOutPhones(
  db: DbExecutor,
  phones: readonly string[],
): Promise<Set<string>> {
  if (phones.length === 0) return new Set();
  const rows = await db
    .select({ phone: smsOptOuts.phone })
    .from(smsOptOuts)
    .where(and(inArray(smsOptOuts.phone, [...new Set(phones)]), eq(smsOptOuts.optedOut, true)));
  return new Set(rows.map((row) => row.phone));
}

/**
 * Wrap the platform SMS sender so a number on the STOP list is never texted,
 * and `sendCourtesyMessage` skips WhatsApp for it too.
 *
 * The refusal is a non-retryable `failed` with code `opted_out` rather than a
 * skip, so a phone-only diver's delivery row says why no text arrived instead
 * of looking like the channel was never set up. AWS refuses the same number on
 * its side too; this check is what makes the refusal ours and immediate.
 */
// no-shop-ok: machinery that holds no shop's data
export function stopListedSmsProvider(db: DbExecutor, inner: PlainTextProvider): PlainTextProvider {
  return {
    configured: inner.configured,
    isStopListed: (phone) => isSmsOptedOut(db, phone),
    async send(message, options) {
      if (await isSmsOptedOut(db, message.to)) {
        return { status: "failed", retryable: false, errorCode: "opted_out" };
      }
      return inner.send(message, options);
    },
  };
}
