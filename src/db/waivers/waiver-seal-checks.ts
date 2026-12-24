import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import { asBoolean } from "@/db/platform/sql-values";
import { shops, waiverRecords } from "@/db/schema";
import {
  recordKeyOf,
  recordWaiverSealVerdict,
  sealWaiverRecord,
} from "@/db/waivers/waiver-records";
import { log } from "@/lib/platform/log";
import {
  computeWaiverIntegrityHash,
  isWaiverIntegrityVersion,
  waiverIntegrityVerdict,
} from "@/lib/waivers/waiver-integrity";
import { WAIVER_SEALED_COLUMNS } from "./waiver-record-columns";
import { acknowledgedWaiverSeals } from "./waiver-seal-acknowledgements";

/** Rows read and re-checked per statement. */
const WAIVER_SEAL_CHECK_BATCH = 200;
/** Rows one nightly pass re-checks at most; the rest wait for the next night, oldest first. */
const WAIVER_SEAL_CHECK_LIMIT = 4_000;

export type WaiverSealCheckSummary = {
  /** Sealed releases whose verdict this pass re-wrote. */
  checked: number;
  /**
   * Of those, how many failed verification, or had their seal removed, and
   * carry no acknowledgement matching their current state.
   */
  invalid: number;
  /** Broken releases a manager acknowledged as they stand now: logged, not an alarm. */
  acknowledged: number;
  /** Of those, how many passed (or had never been checked) the last time: a seal that broke since. */
  newlyInvalid: number;
  resealedDemo: number;
  /** True when the pass stopped at its limit with sealed releases still unchecked tonight. */
  capped: boolean;
};

/**
 * Whether a pass checks in healthy: no release it checked is broken and
 * unacknowledged. Every broken one counts, not only one that broke since the
 * last check, because "already failing" is read from a column the tamperer
 * can write too. A release stays an alarm every night until a manager records
 * that they looked into it (`acknowledgeBrokenWaiverSeal`), an
 * appended row outside `waiver_records` pinned to the release's state, so an
 * edit after it rings again. A pass that
 * stopped at its limit is not one on its own; the next night starts with the
 * rows checked longest ago, so every row comes round.
 */
export function waiverSealPassHealthy(summary: WaiverSealCheckSummary): boolean {
  return summary.invalid === 0;
}

/**
 * **The nightly re-check of every signed release's seal**,
 * across every shop: recomputes `verifyWaiverIntegrity` and re-writes the
 * cached verdict (`integrity_valid`, `integrity_checked_at`) that the signature
 * log's "Unsealed or changed" view filters on. A seal is written with a verdict
 * (`waiverIntegrityVerdict`), so this pass exists for the edit nobody made
 * through DiveDay: a row changed straight in the database reads `invalid` on
 * every page that shows it at once, and lands in the view by the next pass.
 *
 * A sealed row (a hash and a seal version) is verified. A row missing either
 * is checked too when its seal has been **removed** rather than broken: it
 * carries a verdict, which only a seal is written with, or it is a signed,
 * non-imported release: every signing path seals as it writes
 * (`completeWaiver`, `recordInPersonWaiver`), so one without a seal has had it
 * removed. Such a row is written `invalid`. An imported record is unsealed by
 * design, never alarmed, and the view finds it by its nulls. Oldest verdict first (never-checked before all; one dated
 * after now ahead of those, since a forged future time would otherwise never
 * come due), and only rows checked at a time other than `now`, so a row is
 * read once per pass and a large log is covered over several nights rather
 * than in one run past the function's time limit.
 *
 * Each batch is read `FOR UPDATE` and written in one transaction, so an edit
 * cannot land between the read and the verdict about it; a re-seal (a merge's
 * refile, an erasure) waits for the batch and then writes its own verdict.
 * Each broken release is logged by its shop's id and its own, and nothing
 * else: never a diver's name or a medical answer leaves it.
 */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function recheckWaiverSeals(
  db: DbExecutor,
  options: { now: Date; batchSize?: number; limit?: number },
): Promise<WaiverSealCheckSummary> {
  const batchSize = options.batchSize ?? WAIVER_SEAL_CHECK_BATCH;
  const limit = options.limit ?? WAIVER_SEAL_CHECK_LIMIT;
  const summary: WaiverSealCheckSummary = {
    checked: 0,
    invalid: 0,
    acknowledged: 0,
    newlyInvalid: 0,
    resealedDemo: 0,
    capped: false,
  };
  const unsealed = or(isNull(waiverRecords.integrityHash), isNull(waiverRecords.integrityVersion));
  const sealRemoved = and(
    unsealed,
    or(
      isNotNull(waiverRecords.integrityValid),
      and(
        inArray(waiverRecords.status, ["completed", "medical_review"]),
        or(isNull(waiverRecords.signatureMethod), ne(waiverRecords.signatureMethod, "imported")),
        isNotNull(waiverRecords.signedAt),
      ),
    ),
  );
  const due = and(
    or(
      and(isNotNull(waiverRecords.integrityHash), isNotNull(waiverRecords.integrityVersion)),
      sealRemoved,
    ),
    or(
      isNull(waiverRecords.integrityCheckedAt),
      lt(waiverRecords.integrityCheckedAt, options.now),
      gt(waiverRecords.integrityCheckedAt, options.now),
    ),
  );

  while (summary.checked < limit) {
    const take = Math.min(batchSize, limit - summary.checked);
    const read = await db.transaction(async (tx) => {
      const rows = await tx
        .select({
          record: WAIVER_SEALED_COLUMNS,
          shopId: waiverRecords.shopId,
          shopIsDemo: shops.isDemo,
          previousVerdict: waiverRecords.integrityValid,
        })
        .from(waiverRecords)
        .innerJoin(shops, eq(shops.id, waiverRecords.shopId))
        .where(due)
        .orderBy(
          ...unshownOrder(
            sql`coalesce(${waiverRecords.integrityCheckedAt} > ${options.now}, false) desc`,
            sql`${waiverRecords.integrityCheckedAt} asc nulls first`,
            waiverRecords.id,
          ),
        )
        .limit(take)
        .for("update", { of: waiverRecords });

      const verdicts = rows.map((row) => {
        const { integrityHash, integrityVersion } = row.record;
        const sealed = Boolean(integrityHash && integrityVersion);
        let verdict = sealed
          ? waiverIntegrityVerdict(row.record, options.now)
          : { integrityValid: false, integrityCheckedAt: options.now };
        let resealed = false;
        if (
          !verdict.integrityValid &&
          row.shopIsDemo &&
          isWaiverIntegrityVersion(integrityVersion)
        ) {
          const again = {
            ...row.record,
            integrityHash: computeWaiverIntegrityHash(row.record, integrityVersion),
          };
          verdict = waiverIntegrityVerdict(again, options.now);
          row.record = again;
          resealed = true;
        }
        // A sealed row always verifies to a verdict; one that somehow read
        // otherwise stops the pass rather than being selected again forever.
        if (verdict.integrityValid === null)
          throw new Error("recheckWaiverSeals: a due row read as unsealed");
        return { row, sealed, verdict, resealed };
      });
      // Read in the batch's transaction, after the rows are locked, so the
      // state an acknowledgement is matched against is the state judged.
      const covered = await acknowledgedWaiverSeals(
        tx,
        verdicts.filter(({ verdict }) => !verdict.integrityValid).map(({ row }) => row),
      );
      for (const { row, sealed, verdict, resealed } of verdicts) {
        if (resealed) {
          await sealWaiverRecord(tx, recordKeyOf(row.record), row.record, options.now);
          summary.resealedDemo += 1;
        } else {
          await recordWaiverSealVerdict(tx, recordKeyOf(row.record), verdict);
        }
        summary.checked += 1;
        if (!verdict.integrityValid) {
          const newly = row.previousVerdict !== false;
          const acknowledged = covered.has(row.record.id);
          if (acknowledged) summary.acknowledged += 1;
          else summary.invalid += 1;
          if (newly) summary.newlyInvalid += 1;
          log("cron_waiver_seals.seal_invalid", acknowledged ? "warn" : "error", {
            shopId: row.shopId,
            recordId: row.record.id,
            sealRemoved: !sealed,
            newly,
            acknowledged,
          });
        }
      }
      return rows.length;
    });
    if (read < take) return summary;
  }

  const [more] = await db.select({ id: waiverRecords.id }).from(waiverRecords).where(due).limit(1);
  summary.capped = Boolean(more);
  return summary;
}

/**
 * **The people whose signed evidence is compromised** (attacker review B1): anyone with a release
 * at this shop whose seal failed its last
 * check, whatever that release's status now and whether or not it is the one
 * a seat would read. A tampered referral flipped back to pending, or
 * backdated behind a clean signature, stops being the effective release but
 * stays a changed record, so readiness holds the person on it.
 *
 * Only a clean release **signed after** the failed check clears it: the
 * desk's way out is to send the waiver and have the diver sign again. An
 * older clean signature never does, so backdating cannot reach it.
 */
export function personSealFailed(shopId: SQLWrapper, personId: SQLWrapper) {
  // A column on the readiness row read rather than a read of its own: the
  // render budgets count statements, and the hold rides the query that
  // already joins each seat's person (`listTripsWaiverStatuses`).
  return sql`exists (select 1 from ${waiverRecords} as failed
    where failed.shop_id = ${shopId}
    and failed.person_id = ${personId}
    and failed.integrity_valid = false
    and not exists (select 1 from ${waiverRecords} as clean
      where clean.shop_id = failed.shop_id
      and clean.person_id = failed.person_id
      and clean.integrity_valid = true
      and clean.signed_at > failed.integrity_checked_at))`.mapWith(asBoolean);
}
