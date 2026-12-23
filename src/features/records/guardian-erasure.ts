import { and, eq, exists, isNull, or, sql } from "drizzle-orm";
import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { asText } from "@/db/platform/sql-values";
import { type WaiverRecord, waiverDrafts, waiverRecords } from "@/db/schema/index";
import { eraseWaiverGuardianEmail } from "@/db/waivers/waiver-records";
import { forgetClaudeCallContent } from "@/features/ai/claude-call-content";
import { nowDate } from "@/lib/time/clock";
import {
  computeWaiverIntegrityHash,
  verifyWaiverIntegrity,
  WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED,
  WAIVER_INTEGRITY_VERSION_MOVED,
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";

export type GuardianEmailErasure =
  | { ok: true; erased: number }
  | { ok: false; reason: "not_authorized" | "not_found" };

const normalized = (email: string) => email.trim().toLowerCase();

/**
 * Erase a co-signing guardian's email address, and only that (H-20261007-guardian-email-erasure).
 * Nulls `guardian_email` on every live release in this shop carrying it and strips it from drafts; name,
 * relationship and timestamps stay. A release that verified before is re-sealed as version 4 and reads as
 * redacted; an unsealed or failing one stays as it was. The diver-erasure permission is re-read here, and the
 * address must be on a release of the diver in view, in this shop.
 */
export async function eraseGuardianEmail(
  db: AppDb,
  input: { shopId: string; personId: string; email: string; actorPersonId: string; now?: Date },
): Promise<GuardianEmailErasure> {
  const email = normalized(input.email);
  if (!email) return { ok: false, reason: "not_found" };
  return db.transaction(async (tx) => {
    if (!(await canPerson(tx, input.shopId, input.actorPersonId, "erasePersonalData"))) {
      return { ok: false, reason: "not_authorized" } as const;
    }
    const sameAddress = sql`lower(trim(${waiverRecords.guardianEmail})) = ${email}`;
    // Any door's draft counts.
    const sameDraftAddress = sql`lower(trim(${waiverDrafts.guardian}->>'email')) = ${email}`;
    const draftedHere = exists(
      tx
        .select({ id: waiverDrafts.id })
        .from(waiverDrafts)
        .where(
          and(
            eq(waiverDrafts.shopId, input.shopId),
            eq(waiverDrafts.waiverRecordId, waiverRecords.id),
            sameDraftAddress,
          ),
        ),
    );
    // Signed or still a draft: an unsubmitted address was handed over all the same.
    const [anchor] = await tx
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.shopId, input.shopId),
          eq(waiverRecords.personId, input.personId),
          or(sameAddress, draftedHere),
        ),
      )
      .limit(1);
    if (!anchor) return { ok: false, reason: "not_found" } as const;

    const now = input.now ?? nowDate();
    const records = await tx
      .select()
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.shopId, input.shopId),
          sameAddress,
          isNull(waiverRecords.anonymizedAt),
        ),
      )
      .for("update");
    for (const record of records) {
      const resealable =
        (record.integrityVersion === WAIVER_INTEGRITY_VERSION_SIGNED ||
          record.integrityVersion === WAIVER_INTEGRITY_VERSION_MOVED ||
          record.integrityVersion === WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED) &&
        verifyWaiverIntegrity(record) === "valid";
      const redacted: WaiverRecord = {
        ...record,
        guardianEmail: null,
        guardianEmailErasedAt: now,
        guardianEmailErasedByPersonId: input.actorPersonId,
      };
      const written: WaiverRecord = resealable
        ? {
            ...redacted,
            integrityHash: computeWaiverIntegrityHash(
              redacted,
              WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED,
            ),
            integrityVersion: WAIVER_INTEGRITY_VERSION_GUARDIAN_REDACTED,
          }
        : redacted;
      await eraseWaiverGuardianEmail(
        tx,
        { shopId: input.shopId, waiverRecordId: record.id },
        { actorPersonId: input.actorPersonId, now, written },
      );
    }

    // Nothing sealed on a draft, and no erasure stamp: the stamp forbids an address the guardian may still give.
    const drafts = await tx
      .update(waiverDrafts)
      .set({ guardian: sql`jsonb_set(${waiverDrafts.guardian}, '{email}', 'null'::jsonb)` })
      .where(and(eq(waiverDrafts.shopId, input.shopId), sameDraftAddress))
      .returning({ id: waiverDrafts.waiverRecordId });
    const touched = new Set([
      ...records.map((record) => record.id),
      ...drafts.map((row) => row.id),
    ]);
    // The text is keyed to nobody (ADR 20261023-claude-call-content).
    await forgetClaudeCallContent(tx, { shopId: input.shopId, now });
    return { ok: true, erased: touched.size } as const;
  });
}

/** Signed and drafted guardian addresses on one diver's releases, shop-scoped, distinct by mailbox. */
export async function listGuardianEmails(
  db: AppDb,
  shopId: string,
  personId: string,
): Promise<string[]> {
  const signed = await db
    .select({ email: sql`${waiverRecords.guardianEmail}`.mapWith(asText) })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        sql`${waiverRecords.guardianEmail} is not null`,
      ),
    );
  const drafted = await db
    .select({ email: sql`${waiverDrafts.guardian}->>'email'`.mapWith(asText) })
    .from(waiverDrafts)
    .innerJoin(
      waiverRecords,
      and(
        eq(waiverRecords.id, waiverDrafts.waiverRecordId),
        eq(waiverRecords.shopId, waiverDrafts.shopId),
      ),
    )
    .where(
      and(
        eq(waiverDrafts.shopId, shopId),
        eq(waiverRecords.personId, personId),
        sql`nullif(trim(${waiverDrafts.guardian}->>'email'), '') is not null`,
      ),
    );
  const rows = [...signed, ...drafted];
  const seen = new Map<string, string>();
  for (const { email } of rows) {
    // Both queries exclude null emails; signed rows may still contain whitespace.
    const key = normalized(email);
    if (key && !seen.has(key)) seen.set(key, email.trim());
  }
  return [...seen.values()];
}
