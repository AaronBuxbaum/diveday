import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { courseFormRecords, waiverRecords } from "@/db/schema";
import { WAIVER_SEALED_COLUMNS } from "@/db/waivers/waiver-record-columns";
import { nowDate } from "@/lib/time/clock";
import {
  COURSE_FORM_INTEGRITY_VERSION_ERASED,
  COURSE_FORM_INTEGRITY_VERSION_SIGNED,
  courseFormSeal,
} from "@/lib/training/course-form-integrity";
import {
  computeWaiverIntegrityHash,
  isWaiverIntegrityVersion,
  waiverIntegrityVerdict,
} from "@/lib/waivers/waiver-integrity";

/** Rows one `UPDATE … FROM (VALUES …)` carries; four bound parameters each. */
const RESEAL_CHUNK = 500;

/**
 * **Seal a copied demo shop's signed evidence over the copy's own rows.**
 *
 * A visitor's demo is written from a copy of a shop this process built
 * (`mintDemoShop`, `demo-template.ts`), with every id, the
 * slug and the name swapped. A seal covers the release's id, shop, diver,
 * booking and template, and the template words that name the shop, so every
 * seal the copy carried over was a seal of the *other* shop's rows: every
 * release in a minted demo read "changed", readiness held every diver on it
 * (`personSealFailed`), and the nightly check logged each one as tampering
 * (`cron_waiver_seals.seal_invalid`).
 *
 * The copy is the seed's own untouched evidence, so this re-seals each sealed
 * row under the version it already declares, the way `seedWaiverEvidence`
 * seals the shop it builds. The verdict keeps its check time, so the nightly
 * pass's order is the source's. A version this build does not know is left as
 * it is: such a row reads `invalid` everywhere, the copy included.
 */
export async function resealCopiedEvidence(db: DbExecutor, shopId: string): Promise<void> {
  const now = nowDate();
  const releases = await db
    .select({ record: WAIVER_SEALED_COLUMNS, checkedAt: waiverRecords.integrityCheckedAt })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        isNotNull(waiverRecords.integrityHash),
        isNotNull(waiverRecords.integrityVersion),
      ),
    );
  const resealed = releases.flatMap(({ record, checkedAt }) => {
    const version = record.integrityVersion;
    if (!isWaiverIntegrityVersion(version)) return [];
    const sealed = { ...record, integrityHash: computeWaiverIntegrityHash(record, version) };
    const verdict = waiverIntegrityVerdict(sealed, checkedAt ?? now);
    return [{ id: record.id, hash: sealed.integrityHash, ...verdict }];
  });
  for (let start = 0; start < resealed.length; start += RESEAL_CHUNK) {
    const rows = sql.join(
      resealed
        .slice(start, start + RESEAL_CHUNK)
        .map(
          (row) =>
            sql`(${row.id}::uuid, ${row.hash}::text, ${row.integrityValid}::boolean, ${row.integrityCheckedAt}::timestamptz)`,
        ),
      sql`, `,
    );
    await db.execute(sql`
      update ${waiverRecords} as target set
        integrity_hash = source.integrity_hash,
        integrity_valid = source.integrity_valid,
        integrity_checked_at = source.integrity_checked_at
      from (values ${rows}) as source (id, integrity_hash, integrity_valid, integrity_checked_at)
      where target.id = source.id
    `);
  }

  const forms = await db
    .select()
    .from(courseFormRecords)
    .where(and(eq(courseFormRecords.shopId, shopId), isNotNull(courseFormRecords.integrityHash)));
  const formSeals = forms.flatMap((record) => {
    const version = record.integrityVersion;
    if (
      version !== COURSE_FORM_INTEGRITY_VERSION_SIGNED &&
      version !== COURSE_FORM_INTEGRITY_VERSION_ERASED
    )
      return [];
    return [{ id: record.id, hash: courseFormSeal(record, version).integrityHash }];
  });
  for (let start = 0; start < formSeals.length; start += RESEAL_CHUNK) {
    const rows = sql.join(
      formSeals
        .slice(start, start + RESEAL_CHUNK)
        .map((row) => sql`(${row.id}::uuid, ${row.hash}::text)`),
      sql`, `,
    );
    await db.execute(sql`
      update ${courseFormRecords} as target set integrity_hash = source.integrity_hash
      from (values ${rows}) as source (id, integrity_hash)
      where target.id = source.id
    `);
  }
}
