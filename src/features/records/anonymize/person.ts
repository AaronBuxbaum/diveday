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

/** Every column `listDiverSummaries` already refuses to ship to the browser, plus the rest. */
const ERASED_PERSON_COLUMNS = {
  fullName: ANONYMIZED_PERSON_NAME,
  staffPhotoPath: null,
  diverPhotoPath: null,
  diverPhotoSuppressed: true,
  // Must be null, not a sentinel: `people_shop_email_unique` is a partial
  // unique index on lower(email) over the live rows, and while an erased
  // person is always soft-deleted (so outside that index), a shared sentinel
  // address would still be a standing collision hazard for any future change
  // to that predicate — and an address nobody owns is not an erasure.
  email: null,
  phone: null,
  emergencyContactName: null,
  emergencyContactPhone: null,
  dateOfBirth: null,
  // The age answer stands in for the date above, and its author goes with it.
  adultAttestedAt: null,
  adultAttestedByPersonId: null,
  diveInsurance: null,
  locale: null,
  courtesyEmailOptOutAt: null,
  // A statement this person made about their own diving, and the erasure takes
  // it with the certifications it stands in for — leaving it would keep saying
  // something about a body whose record is supposed to be gone.
  noCertificationDeclaredAt: null,
  // Its eraser goes with it, both halves. The clear is only meaningful as a
  // correction *of* the stamp above, so keeping it would leave this record
  // asserting that a named staff member corrected a statement that is no longer
  // there — an assertion about a body whose record is supposed to be gone.
  noCertificationClearedAt: null,
  noCertificationClearedByPersonId: null,
  drysuitExperienceSeenAt: null,
  drysuitExperienceSeenByPersonId: null,
  drysuitExperienceSeenNote: null,
  // When they last dived, as staff recorded it: a fact about this person's
  // diving, and the erasure takes it with the rest.
  lastDiveOn: null,
  lastDiveReportedOn: null,
  // A published name is a personal name, and it is the one that was on a page
  // the whole internet could read. Unreachable today — `anonymizeDiver` refuses
  // anybody holding a staff role, and the only way to lose every staff role is
  // `removeStaffMember`, which clears both of these in its own transaction — so
  // this is two guards deep rather than a live gap. It costs nothing here and
  // stops the erasure set depending on that refusal never being relaxed.
  //
  // Both halves, and in this order for the check constraint's sake: the pair
  // must be null together, and a `set` writing one without the other would be
  // refused by the database.
  crewPublicConsentAt: null,
  crewPublicName: null,
  publicStaffProfileEnabled: false,
  publicStaffProfile: null,
} as const;

/**
 * Every `people` row whose `merged_into_person_id` chain resolves to this one.
 *
 * A merge into a record that was itself later merged makes this a chain rather
 * than a single hop, so it is walked breadth-first. The `seen` set makes the
 * walk terminate even if malformed pointers form a cycle; there is no depth
 * cap that could silently leave identity data behind.
 */
export async function mergedIntoChain(
  tx: AppTransaction,
  shopId: string,
  personId: string,
): Promise<string[]> {
  const found: string[] = [];
  const seen = new Set<string>([personId]);
  let frontier = [personId];
  while (frontier.length > 0) {
    const rows = await tx
      .select({ id: peopleWithRemoved.id })
      .from(includingRemoved(peopleWithRemoved))
      .where(
        and(
          eq(peopleWithRemoved.shopId, shopId),
          inArray(peopleWithRemoved.mergedIntoPersonId, frontier),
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

/** The erasure's "people" sweep. */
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
  // Include staged PUTs: erasure may race an upload whose provider response has not arrived.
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

  // Every record that was merged *into* this one, however deep the chain.
  //
  // A merge (`./diver-merge`) soft-deletes the source, points it at the
  // survivor, and leaves every identifying column on it — and contact fields
  // only move onto the survivor where the survivor's own field was null, so the
  // source's distinct email and phone survive on that shell **only**. Nothing
  // could then reach it: the diver record page redirects a merged id to the
  // survivor before rendering, and that page is the only surface carrying the
  // erase form. So an erasure of the survivor used to leave the real name, the
  // old address and the phone number on file permanently, with no way to erase
  // them by hand. Following the pointer is what makes ADR
  // 20260802-diver-data-erasure true for a merged diver.
  //
  // The shells keep existing — they are soft-deleted rows several history
  // tables still reference, and deleting one is not an option
  // (ADR 20260820-every-delete-is-soft). What goes is the identity, not the row,
  // so the merge audit trail (`merged_into_person_id`, `merged_at`,
  // `merged_by_person_id`) is deliberately left in place.
  if (mergedShellIds.length)
    await tx
      .update(peopleWithRemoved)
      .set({
        ...ERASED_PERSON_COLUMNS,
        anonymizedAt: now,
        anonymizedByPersonId: ctx.actorPersonId,
      })
      .where(inArray(peopleWithRemoved.id, mergedShellIds));

  // Retry rows now carry a durable subject handle even for person-only
  // notifications with no booking or contact address. Sweep that binding
  // before commit so a claimed payload cannot be requeued after this erase.
  await tx
    .delete(notificationSendQueue)
    .where(
      and(
        eq(notificationSendQueue.shopId, shopId),
        inArray(notificationSendQueue.recipientPersonId, [personId, ...mergedShellIds]),
      ),
    );

  // The person is no longer a diver of this shop; nothing downstream may treat
  // an erased record as an active one of any kind.
  await tx.delete(personRoles).where(eq(personRoles.personId, personId));

  // Former staff may later hold only a diver role and become eligible for
  // erasure. Their own credential versions still contain personal dates even
  // when the current credential was deleted during offboarding. The merge
  // guard prevents staff history from being present on a merged-away shell, so
  // this intentionally follows only the directly erased person.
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

  // A device a former staffer opted in: its endpoint and keys are a login of
  // theirs. Leaving a staff role clears it already; this holds whatever missed it.
  await tx
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.shopId, shopId), eq(pushSubscriptions.personId, personId)));

  // A former staffer is erasable, and the note on their own hours or days away
  // is their own words (often health or family). The dates stay: they are the
  // shop's record of who was rostered.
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

/** The erasure's "rows that are only about the person, and are not evidence" sweep. */
export async function scrubPersonOnlyRows(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // Deleted outright rather than blanked: a row of all-nulls preserves nothing
  // worth keeping.
  // The plain ones first, from the registry: a rental fit is body measurement,
  // staff prose about a person is personal data end to end (its body column
  // carries a non-blank check, so there is nothing to redact it *to*), and
  // something found aboard with their name on it is about their belongings.
  await deleteRegisteredPersonRows(tx, ctx);
  // A recap link to one of their bookings opens nothing after the erasure
  //: the epoch it signed moves on.
  await retireRecapLinks(tx, { shopId, personId });
  // Every capability that opens something of this person's: their own
  // (courtesy-email unsubscribe) and their interests' (last-minute-list
  // unsubscribe). The interest ones name it by foreign key, so they go here,
  // before `scrubInterests` deletes the interest, or that delete would raise
  // 23503 and roll back every other redaction with it.
  // The person branch is not shop-filtered: whatever shop a row names, a link
  // that opens this person goes with them.
  // A staff credential naming them (a calendar feed, `merge: "refuse"`) is
  // revoked by `scrubStandingCredentials` instead, so the record of it stays.
  // A door to one of their releases (`waiver_link` or
  // `release_link`) goes too; the releases stay as evidence, and nothing
  // opens them again.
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

/** Every table in the schema by its database name, for the registry's deletes. */
const SCHEMA_TABLES = new Map<string, PgTable>(
  Object.values(schema).flatMap((value) =>
    is(value, PgTable) ? [[getTableName(value), value] as const] : [],
  ),
);

/**
 * The registry's plain deletes (`erasedPersonRowDeletes`, `./person-columns`):
 * every row of this shop that names the person, or a record merged into them,
 * in a column whose fate is a bare `delete`. A table or column the schema no longer has throws, which rolls
 * the erasure back rather than reporting one that skipped a table.
 */
async function deleteRegisteredPersonRows(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<void> {
  // The records merged into this one too: a writer that still held a merged-away
  // id can have left the person's own rows on the shell.
  const chain = [ctx.personId, ...ctx.mergedShellIds];
  for (const { table: name, column: columnName } of erasedPersonRowDeletes()) {
    // `registeredTable` is the one write `erasure-coverage.test.ts` reads by name
    // rather than by schema identifier: it stands for every registry delete.
    const registeredTable = SCHEMA_TABLES.get(name);
    const columns = registeredTable ? Object.values(getTableColumns(registeredTable)) : [];
    const shopColumn = columns.find((column) => column.name === "shop_id");
    const personColumn = columns.find((column) => column.name === columnName);
    if (!registeredTable || !shopColumn || !personColumn) {
      throw new Error(`anonymize: registry delete ${name}.${columnName} names no live column`);
    }
    await tx
      .delete(registeredTable)
      .where(and(eq(shopColumn, ctx.shopId), inArray(personColumn, chain)));
  }
}

/** The erasure's "standing credentials" sweep. */
export async function scrubStandingCredentials(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { personId, now } = ctx;
  // A live feed URL (a staff credential capability, `merge: "refuse"`) is a
  // read credential; revoked rather than deleted so the fact that it was
  // revoked stays on record.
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

/** The erasure's "the diver's own login, if they ever had one" sweep. */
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
    // The account is redacted in place, so its FK cannot erase credential names/material.
    // Include soft-deleted keys; anonymous ceremonies have no account and are untouched.
    await tx.delete(accountPasskeys).where(eq(accountPasskeys.userAccountId, account.id));
    await tx
      .delete(accountPasskeyChallenges)
      .where(eq(accountPasskeyChallenges.userAccountId, account.id));
    await tx
      .delete(accountSignInChallenges)
      .where(eq(accountSignInChallenges.userAccountId, account.id));
    // Their account tokens (verify, reset, invite): capabilities naming the account.
    await tx.delete(capabilities).where(eq(capabilities.userAccountId, account.id));
    await tx.delete(accountSecurity).where(eq(accountSecurity.userAccountId, account.id));
    // A provider login for this account, if one ever existed. Nothing writes
    // this table today — no OAuth provider is configured and no route mounts
    // better-auth's handler — so this deletes nothing, which is exactly why it
    // belongs here now rather than in the change that enables a provider: the
    // row it will one day remove carries `password`, `access_token`,
    // `refresh_token` and `id_token`, the credential
    // material ADR 20260802-diver-data-erasure promises is destroyed, and the
    // person adding a provider will be thinking about sign-in rather than
    // erasure.
    await tx.delete(authProviderAccounts).where(eq(authProviderAccounts.userAccountId, account.id));
    // And better-auth's `verification` model, which is the same gap one step
    // further out: a pending row holds the address in `identifier` and a live
    // bearer token in `value`, and it reaches a person through neither a
    // `shop_id` nor a foreign key — so no structural guard can ever find it,
    // and it is deleted here by the two handles better-auth would have written
    // it under. Read before the redaction below replaces that address, which
    // is the only ordering this block has.
    await tx
      .delete(authVerifications)
      .where(
        inArray(authVerifications.identifier, [
          ...new Set([account.id, account.email, ctx.email].filter((value) => value !== null)),
        ]),
      );
    // Mail to the login address bounces into `email_bounces` too, and that
    // address can differ from `people.email` (the address sweep in
    // `scrubPiiBlob` covers that one). This shop's rows only, as there.
    await tx
      .delete(emailBounces)
      .where(
        and(
          eq(emailBounces.shopId, ctx.shopId),
          sql`lower(${emailBounces.recipient}) = ${account.email.toLowerCase()}`,
        ),
      );
    // Revoke any session issued before this instant — status alone
    // (`disabled` below) is not read by the session lookup itself, so a
    // live sign-in would otherwise keep working until it naturally expires.
    await tx.delete(accountSessions).where(eq(accountSessions.userAccountId, account.id));
    await tx
      .update(userAccounts)
      .set({
        // `email` is NOT NULL and globally unique, so it takes a unique
        // unusable value. `hashed_password` is nullable and
        // still takes one too, deliberately: an explicit value that is not a
        // hash of anything says "this was erased", where a null says only
        // "never set". Nothing verifies against either, which is the point.
        email: `${redactedUniqueValue("erased")}@invalid`,
        hashedPassword: redactedUniqueValue("erased"),
        emailVerifiedAt: null,
        status: "disabled",
      })
      .where(eq(userAccounts.id, account.id));
  }
  return [];
}
