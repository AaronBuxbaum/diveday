import {
  and,
  eq,
  getTableColumns,
  getTableName,
  inArray,
  is,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { retireRecapLinks } from "@/db/after-the-dive/recap-links";
import { markKindIs } from "@/db/boarding/roll-call-subject";
import type { AppTransaction } from "@/db/client";
import { erasedPersonRowDeletes } from "@/db/people/person-columns";
import { freshEachTurn } from "@/db/platform/query-helpers";
import * as schema from "@/db/schema/index";
import {
  accountPasskeyChallenges,
  accountPasskeys,
  accountSecurity,
  accountSessions,
  accountSignInChallenges,
  authProviderAccounts,
  authVerifications,
  capabilities,
  crewAvailabilityBlocks,
  emailBounces,
  includingRemoved,
  interests,
  notificationSendQueue,
  peopleWithRemoved,
  personRoles,
  privatePersonPhotoUploads,
  pushSubscriptions,
  rollCallEventsBothSubjects,
  staffCredentialHistory,
  staffCredentials,
  staffShifts,
  userAccounts,
  waiverRecords,
} from "@/db/schema/index";
import {
  ANONYMIZED_PERSON_NAME,
  REDACTED_TEXT,
  redactedUniqueValue,
} from "@/features/records/anonymization";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";
import { personPurposesThatMerge } from "@/lib/accounts/capabilities";
import { toEmail } from "@/lib/people/email";
import { mustExist } from "@/lib/platform/must-exist";

const ERASED_PERSON_COLUMNS = {
  fullName: ANONYMIZED_PERSON_NAME,
  staffPhotoPath: null,
  diverPhotoPath: null,
  diverPhotoSuppressed: true,
  // Null, not a sentinel: a shared sentinel is a collision hazard for `people_shop_email_unique`.
  email: null,
  phone: null,
  emergencyContactName: null,
  emergencyContactPhone: null,
  dateOfBirth: null,
  adultAttestedAt: null,
  adultAttestedByPersonId: null,
  diveInsurance: null,
  locale: null,
  courtesyEmailOptOutAt: null,
  noCertificationDeclaredAt: null,
  // The clear only means something as a correction of the stamp above.
  noCertificationClearedAt: null,
  noCertificationClearedByPersonId: null,
  drysuitExperienceSeenAt: null,
  drysuitExperienceSeenByPersonId: null,
  drysuitExperienceSeenNote: null,
  lastDiveOn: null,
  lastDiveReportedOn: null,
  // Unreachable today (staff are refused and `removeStaffMember` clears both), but the erasure set should
  // not depend on that. Both together for the check constraint.
  crewPublicConsentAt: null,
  crewPublicName: null,
  publicStaffProfileEnabled: false,
  publicStaffProfile: null,
} as const;

/** Walked breadth-first; `seen` terminates a malformed cycle. No depth cap that could leave identity behind. */
export async function mergedIntoChain(
  tx: AppTransaction,
  shopId: string,
  personId: string,
): Promise<string[]> {
  const found: string[] = [];
  const seen = new Set<string>([personId]);
  let frontier = [personId];
  while (frontier.length > 0) {
    const rows = await freshEachTurn(
      tx
        .select({ id: peopleWithRemoved.id })
        .from(includingRemoved(peopleWithRemoved))
        .where(
          and(
            eq(peopleWithRemoved.shopId, shopId),
            inArray(peopleWithRemoved.mergedIntoPersonId, frontier),
          ),
        ),
    );
    frontier = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      found.push(row.id);
      frontier.push(row.id);
    }
  }
  return found;
}

export async function scrubPersonRecord(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now } = ctx;
  const { mergedShellIds } = ctx;
  const profileOwners = [personId, ...mergedShellIds];
  const profileRows = await tx
    .select({
      profile: peopleWithRemoved.publicStaffProfile,
      photoPath: peopleWithRemoved.staffPhotoPath,
      diverPhotoPath: peopleWithRemoved.diverPhotoPath,
    })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, profileOwners)));
  for (const row of profileRows) {
    for (const url of row.profile?.photoUrls ?? []) await ctx.retire("staff_profile", url);
    await ctx.retire("staff_profile", row.photoPath);
  }
  // Staged PUTs too: erasure may race an upload.
  const uploads = await tx
    .update(privatePersonPhotoUploads)
    .set({ state: "retired" })
    .where(
      and(
        eq(privatePersonPhotoUploads.shopId, shopId),
        inArray(privatePersonPhotoUploads.personId, profileOwners),
      ),
    )
    .returning({ url: privatePersonPhotoUploads.url });
  for (const upload of uploads) await ctx.retire("staff_profile", upload.url);
  await tx
    .update(peopleWithRemoved)
    .set({
      ...ERASED_PERSON_COLUMNS,
      deletedAt: ctx.deletedAt,
      anonymizedAt: now,
      anonymizedByPersonId: ctx.actorPersonId,
    })
    .where(eq(peopleWithRemoved.id, personId));

  // Every record merged into this one: a merged shell keeps its own distinct email and phone and no page
  // can erase it by hand. The identity goes, the row and merge audit trail stay
  // (ADR 20260820-every-delete-is-soft).
  if (mergedShellIds.length)
    await tx
      .update(peopleWithRemoved)
      .set({
        ...ERASED_PERSON_COLUMNS,
        anonymizedAt: now,
        anonymizedByPersonId: ctx.actorPersonId,
      })
      .where(inArray(peopleWithRemoved.id, mergedShellIds));

  // Sweep retry bindings before commit, so a claimed payload cannot be requeued after this erasure.
  await tx
    .delete(notificationSendQueue)
    .where(
      and(
        eq(notificationSendQueue.shopId, shopId),
        inArray(notificationSendQueue.recipientPersonId, [personId, ...mergedShellIds]),
      ),
    );

  await tx.delete(personRoles).where(eq(personRoles.personId, personId));

  // A former staffer's own credential versions hold personal dates. Only the directly erased person: the
  // merge guard keeps staff history off merged shells.
  await tx.delete(staffCredentialHistory).where(
    and(
      eq(staffCredentialHistory.shopId, shopId),
      inArray(
        staffCredentialHistory.credentialId,
        tx
          .select({ id: staffCredentials.id })
          .from(staffCredentials)
          .where(and(eq(staffCredentials.shopId, shopId), eq(staffCredentials.personId, personId))),
      ),
    ),
  );

  await tx
    .update(rollCallEventsBothSubjects)
    .set({
      note: null,
      credentialSnapshot: null,
      credentialSnapshotStartedAt: null,
      credentialSnapshotCapturedAt: null,
    })
    .where(
      and(
        eq(rollCallEventsBothSubjects.shopId, shopId),
        markKindIs(rollCallEventsBothSubjects, "crew"),
        eq(rollCallEventsBothSubjects.crewPersonId, personId),
        or(
          isNotNull(rollCallEventsBothSubjects.note),
          isNotNull(rollCallEventsBothSubjects.credentialSnapshot),
        ),
      ),
    );

  await tx
    .update(staffCredentials)
    .set({
      name: REDACTED_TEXT,
      issuingBody: null,
      identifier: null,
      issuedAt: null,
      renewsAt: null,
      reviewNote: null,
      deletedAt: now,
      deletedByPersonId: ctx.actorPersonId,
      updatedAt: now,
    })
    .where(and(eq(staffCredentials.shopId, shopId), eq(staffCredentials.personId, personId)));

  // A device endpoint a former staffer opted in.
  await tx
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.shopId, shopId), eq(pushSubscriptions.personId, personId)));

  // The note is their own words; the dates are the shop's roster record.
  await tx
    .update(staffShifts)
    .set({ note: null })
    .where(and(eq(staffShifts.shopId, shopId), eq(staffShifts.personId, personId)));
  await tx
    .update(crewAvailabilityBlocks)
    .set({ note: null })
    .where(
      and(eq(crewAvailabilityBlocks.shopId, shopId), eq(crewAvailabilityBlocks.personId, personId)),
    );

  return [];
}

export async function scrubPersonOnlyRows(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // Deleted outright: a row of all-nulls keeps nothing.
  await deleteRegisteredPersonRows(tx, ctx);
  // The recap epoch moves on.
  await retireRecapLinks(tx, { shopId, personId });
  // Every capability opening something of this person's, before `scrubInterests` deletes the interest (the
  // FK would roll everything back). A staff credential is revoked by `scrubStandingCredentials` instead.
  await tx.delete(capabilities).where(
    or(
      and(
        eq(capabilities.personId, personId),
        notInArray(capabilities.purpose, personPurposesThatMerge("refuse")),
      ),
      and(
        eq(capabilities.shopId, shopId),
        inArray(
          capabilities.waiverRecordId,
          tx
            .select({ id: waiverRecords.id })
            .from(waiverRecords)
            .where(and(eq(waiverRecords.shopId, shopId), eq(waiverRecords.personId, personId))),
        ),
      ),
      and(
        eq(capabilities.shopId, shopId),
        inArray(
          capabilities.interestId,
          tx
            .select({ id: interests.id })
            .from(interests)
            .where(and(eq(interests.shopId, shopId), eq(interests.personId, personId))),
        ),
      ),
    ),
  );
  return [];
}

const SCHEMA_TABLES = new Map<string, PgTable>(
  Object.values(schema).flatMap((value) =>
    is(value, PgTable) ? [[getTableName(value), value] as const] : [],
  ),
);

/**
 * The registry's plain deletes (`erasedPersonRowDeletes`). A missing table or column throws and rolls the
 * erasure back rather than skipping it.
 */
async function deleteRegisteredPersonRows(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<void> {
  // A writer holding a merged-away id may have left rows on the shell.
  const chain = [ctx.personId, ...ctx.mergedShellIds];
  for (const { table: name, column: columnName } of erasedPersonRowDeletes()) {
    // `erasure-coverage.test.ts` reads this name: it stands for every registry delete.
    const registeredTable = mustExist(SCHEMA_TABLES.get(name), `the erased table ${name}`);
    const columns = Object.values(getTableColumns(registeredTable));
    const liveColumn = (wanted: string) =>
      mustExist(
        columns.find((column) => column.name === wanted),
        `the erased column ${name}.${wanted}`,
      );
    const shopColumn = liveColumn("shop_id");
    const personColumn = liveColumn(columnName);
    await tx
      .delete(registeredTable)
      .where(and(eq(shopColumn, ctx.shopId), inArray(personColumn, chain)));
  }
}

export async function scrubStandingCredentials(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { personId, now } = ctx;
  // Revoked, not deleted, so the revocation stays on record.
  await tx
    .update(capabilities)
    .set({ revokedAt: now })
    .where(
      and(
        eq(capabilities.personId, personId),
        inArray(capabilities.purpose, personPurposesThatMerge("refuse")),
        isNull(capabilities.revokedAt),
      ),
    );
  return [];
}

export async function scrubDiverLogin(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { personId } = ctx;
  const [account] = await tx
    .select({ id: userAccounts.id, email: userAccounts.email })
    .from(userAccounts)
    .where(eq(userAccounts.personId, personId))
    .limit(1);
  if (account) {
    // Including soft-deleted keys; anonymous ceremonies have no account.
    await tx.delete(accountPasskeys).where(eq(accountPasskeys.userAccountId, account.id));
    await tx
      .delete(accountPasskeyChallenges)
      .where(eq(accountPasskeyChallenges.userAccountId, account.id));
    await tx
      .delete(accountSignInChallenges)
      .where(eq(accountSignInChallenges.userAccountId, account.id));
    await tx.delete(capabilities).where(eq(capabilities.userAccountId, account.id));
    await tx.delete(accountSecurity).where(eq(accountSecurity.userAccountId, account.id));
    // Nothing writes this table yet, but a provider row would hold tokens the ADR promises to destroy.
    await tx.delete(authProviderAccounts).where(eq(authProviderAccounts.userAccountId, account.id));
    // better-auth's `verification` rows reach a person by neither shop nor FK: deleted by the address and
    // handle, before the redaction below replaces the address.
    await tx
      .delete(authVerifications)
      .where(
        inArray(authVerifications.identifier, [
          ...new Set([account.id, account.email, ctx.email].filter((value) => value !== null)),
        ]),
      );
    // The login address can differ from `people.email`. This shop's rows only.
    await tx
      .delete(emailBounces)
      .where(
        and(
          eq(emailBounces.shopId, ctx.shopId),
          sql`lower(${emailBounces.recipient}) = ${account.email}`,
        ),
      );
    // The session lookup does not read `disabled`, so live sessions must go.
    await tx.delete(accountSessions).where(eq(accountSessions.userAccountId, account.id));
    await tx
      .update(userAccounts)
      .set({
        // An explicit unusable value says "erased" where null says "never set".
        email: toEmail(`${redactedUniqueValue("erased")}@invalid`),
        hashedPassword: redactedUniqueValue("erased"),
        emailVerified: false,
        emailVerifiedAt: null,
        status: "disabled",
      })
      .where(eq(userAccounts.id, account.id));
  }
  return [];
}
