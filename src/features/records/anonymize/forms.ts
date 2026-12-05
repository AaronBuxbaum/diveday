import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import {
  cards,
  certificationJuniorReviews,
  courseFormRecords,
  formDrafts,
  waiverDeliveries,
  waiverRecords,
  waiverSealAcknowledgements,
} from "@/db/schema/index";
import { clearWaiverDrafts } from "@/db/waivers/waiver-drafts";
import { REDACTED_TEXT } from "@/features/records/anonymization";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import {
  buddyMemberNameMatch,
  erasablePhoneDigits,
  logFuzzyMatch,
} from "@/features/records/anonymize/names";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";
import {
  COURSE_FORM_INTEGRITY_VERSION_ERASED,
  courseFormSeal,
  verifyCourseFormIntegrity,
} from "@/lib/training/course-form-integrity";
import {
  computeWaiverIntegrityHash,
  verifyWaiverIntegrity,
  WAIVER_INTEGRITY_VERSION_ERASED,
  waiverIntegrityVerdict,
} from "@/lib/waivers/waiver-integrity";

/** The erasure's "waiver records: strip, retire the link, re-seal under version 2" sweep. */
export async function scrubWaiverRecords(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now, retire } = ctx;
  const waiverRows = await tx
    .select()
    .from(waiverRecords)
    .where(and(eq(waiverRecords.shopId, shopId), eq(waiverRecords.personId, personId)));

  // What any door typed into these releases and never signed — names, the
  // medical answers and alert, a guardian's half.
  await clearWaiverDrafts(
    tx,
    shopId,
    waiverRows.map((record) => record.id),
  );

  for (const record of waiverRows) {
    await retire("waiver_document", record.importSourceDocumentUrl);
    await retire("waiver_document", record.importSourceMedicalDocumentUrl);
    // A physician's evaluation is the diver's own medical document, and goes
    // with the rest of them. The *fact* of the clearance survives — like the
    // certification sighting below, and for the same reason: it is the shop's
    // record of an act it performed, not a document about this person.
    await retire("waiver_document", record.medicalClearanceDocumentUrl);
    // The signed doctor's form the diver sent and nobody has answered yet:
    // the same document, a step earlier.
    await retire("waiver_document", record.diverMedicalFormUrl);

    const [stripped] = await tx
      .update(waiverRecords)
      .set({
        signedName: null,
        medicalAnswers: null,
        // The shop's questions as answered are the diver's own words, and a
        // text answer can carry somebody else's ("my wife Ana dives too").
        // Outside the v2 seal, so destroying them reads as erased, not as
        // tampered (glossary *Shop question*).
        shopAnswers: null,
        // The medical alert for the crew is the diver's own health words.
        // Outside the v2 seal like the answers above, so it
        // reads as erased, not as tampered; its draft goes with the rest of
        // `waiver_drafts` below.
        medicalAlert: null,
        // The guardian's name and email are a third party's personal data
        // held only because they are on this diver's release, and they go
        // with the diver's own. The fact of the co-signature — relationship,
        // provider, when — survives, exactly as `signed_at` does, and is what
        // the v2 seal covers (ADR 20260907-guardian-co-signature).
        guardianName: null,
        guardianEmail: null,
        // The provider's own words for a bounce quote the address they failed
        // to reach, which is the reason `notification_deliveries.provider_detail`
        // is cleared further down. This column is the same text on the waiver's
        // own row, and the per-channel table below carries a copy of it.
        deliveryError: null,
        importedFromLabel: null,
        importSourceDocumentUrl: null,
        importSourceMedicalDocumentUrl: null,
        medicalClearanceDocumentUrl: null,
        diverMedicalFormUrl: null,
        // A still-live record is marked superseded, so nothing reaches it to
        // sign; the links to the person's releases are deleted below.
        startedAt: null,
        supersededAt: record.supersededAt ?? (record.status === "pending" ? now : null),
        anonymizedAt: now,
        anonymizedByPersonId: ctx.actorPersonId,
      })
      .where(eq(waiverRecords.id, record.id))
      .returning();
    if (!stripped) throw new Error("anonymizeDiver: waiver strip returned no row");

    // Only a record whose seal verified before the strip is re-sealed. A record
    // that was never sealed (a pending link) stays unsealed: minting a seal here
    // would manufacture assurance the original signing never had. A record whose
    // seal already fails keeps its hash and version, so it goes on reading as
    // tampered rather than having the edit laundered by a fresh seal — the same
    // rule `refileWaiverRecords` follows. Either way the row's cached verdict
    // is re-written from the row as it now stands.
    const sealed =
      verifyWaiverIntegrity(record) === "valid"
        ? {
            ...stripped,
            integrityHash: computeWaiverIntegrityHash(stripped, WAIVER_INTEGRITY_VERSION_ERASED),
            integrityVersion: WAIVER_INTEGRITY_VERSION_ERASED,
          }
        : stripped;
    await tx
      .update(waiverRecords)
      .set({
        integrityHash: sealed.integrityHash,
        integrityVersion: sealed.integrityVersion,
        ...waiverIntegrityVerdict(sealed, now),
      })
      .where(eq(waiverRecords.id, stripped.id));
  }

  // A manager's note on a broken seal will often restate the answer
  // that was tampered with ("Q4 asthma changed Yes to No"): medical words
  // about this diver, kept beside their release. The fact of the
  // acknowledgement, who and when, stays; the words go.
  if (waiverRows.length > 0) {
    await tx
      .update(waiverSealAcknowledgements)
      .set({ note: REDACTED_TEXT })
      .where(
        and(
          eq(waiverSealAcknowledgements.shopId, shopId),
          inArray(
            waiverSealAcknowledgements.waiverRecordId,
            waiverRows.map((record) => record.id),
          ),
        ),
      );
  }

  // The per-channel mechanics behind the column above (ADR
  // 20260820-waiver-delivery-is-per-channel): one current row per channel, each
  // carrying the provider's own bounce text. Swept by waiver record rather than
  // by booking — a release is attached to a person, and a diver with no seat
  // still has one.
  const waiverRecordIds = waiverRows.map((record) => record.id);
  if (waiverRecordIds.length > 0) {
    await tx
      .update(waiverDeliveries)
      .set({ detail: null })
      .where(
        and(
          eq(waiverDeliveries.shopId, shopId),
          inArray(waiverDeliveries.waiverRecordId, waiverRecordIds),
          isNotNull(waiverDeliveries.detail),
        ),
      );
  }
  return [];
}

/** The erasure's "course form records: strip the names, keep the fact" sweep. */
export async function scrubCourseFormRecords(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now } = ctx;
  // The release's own rule (ADR 20261008-course-forms): the typed name and a
  // guardian's name are this person's (and a third party's) personal data and
  // go; that a form was signed, which version, how and when, is the shop's
  // record of an act and stays. The form's words are the shop's, not the
  // diver's, so they stay too. The seal is re-minted as version 2 over what
  // survives, exactly as the release's is, and only over a record whose seal
  // verified the moment before: erasure must never launder an earlier edit
  const formRecords = await tx
    .select()
    .from(courseFormRecords)
    .where(and(eq(courseFormRecords.shopId, shopId), eq(courseFormRecords.personId, personId)));
  for (const record of formRecords) {
    const stripped = {
      ...record,
      signedName: null,
      guardianName: null,
      anonymizedAt: now,
      anonymizedByPersonId: ctx.actorPersonId,
    };
    const reseal =
      verifyCourseFormIntegrity(record) === "valid"
        ? courseFormSeal(stripped, COURSE_FORM_INTEGRITY_VERSION_ERASED)
        : {};
    await tx
      .update(courseFormRecords)
      .set({
        signedName: null,
        guardianName: null,
        anonymizedAt: now,
        anonymizedByPersonId: ctx.actorPersonId,
        ...reseal,
      })
      .where(and(eq(courseFormRecords.id, record.id), eq(courseFormRecords.shopId, shopId)));
  }
  return [];
}

/** The erasure's "certification evidence" sweep. */
export async function scrubCertificationEvidence(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now } = ctx;
  // The card *sighting* survives (agency, level, status, when it was reviewed);
  // the diver's agency number does not. Cards are archived at the same time: an
  // erased diver has no future readiness to satisfy, and archiving frees the
  // number's partial unique index.
  //
  // Nothing to retire from the blob store here any more: a card never carried a
  // photograph after ADR 20260811-retire-the-digital-card dropped
  // `card_image_url`. Recap photos and waiver documents still do, below.
  const personCards = await tx
    .select()
    .from(cards)
    .where(and(eq(cards.shopId, shopId), eq(cards.personId, personId)));
  await tx
    .delete(certificationJuniorReviews)
    .where(
      and(
        eq(certificationJuniorReviews.shopId, shopId),
        eq(certificationJuniorReviews.personId, personId),
      ),
    );
  // Every kind of card at once: erasure is the one reader that means them all.
  // The level-only columns (the diver's own claimed number, the junior wording)
  // are null on the other kinds already, so clearing them on every row is the
  // same act for each.
  if (personCards.length)
    await tx
      .update(cards)
      .set({
        identifier: sql<string>`'redacted-' || gen_random_uuid()::text`,
        // The diver's own claimed number is theirs too, and it is the one a
        // staffer never overwrote — so erasure has to reach it explicitly.
        declaredIdentifier: null,
        reviewNote: null,
        importedFromLabel: null,
        juniorStatus: null,
        juniorStatusVerifiedAt: null,
        juniorStatusVerifiedByPersonId: null,
        deletedAt: sql`coalesce(${cards.deletedAt}, ${now.toISOString()}::timestamptz)`,
        // Erased with its diver: no card's Undo reaches it.
        deletionKind: "system",
      })
      .where(
        inArray(
          cards.id,
          personCards.map((card) => card.id),
        ),
      );
  return [];
}

/** The erasure's "unfinished forms" sweep. */
export async function scrubUnfinishedForms(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId } = ctx;
  // `form_drafts.fields` is whatever a staffer had typed into a form and not
  // yet submitted, and on a `new_diver` draft that is a person's name, address,
  // phone and emergency contact. `person_id` on the row is the **author**, so
  // no person-scoped sweep reaches the subject: a draft about this diver sits
  // under a staff member's id.
  //
  // The bound the table was trusted to have is smaller than it looked. Its
  // reader drops anything over 24h and `NEVER_DRAFTED` keeps card, medical and
  // token fields out — but not a name, an address or a phone, and the retention
  // prune runs **weekly** against that one-day cutoff (`8 3 * * 0`). So a draft
  // could outlive an erasure by five more days.
  //
  // Deleted rather than redacted. A draft is one person's unfinished work about
  // one subject: clearing the field that matched would leave the other three
  // standing, because only the address field ever equals the address. The row
  // is the unit that is about somebody, so the row is the unit that goes.
  //
  // **All three handles, not just the address.** The first cut of this ran only
  // when `ctx.email` was non-null, and `people.email` is nullable — so a
  // phone-only walk-in's draft survived the erasure entirely while the coverage
  // guard read green, because that guard sees the `delete` statement and not the
  // `if` above it. A `security-reviewer` pass caught it. The name handle is what
  // makes the sweep unconditional: `people.full_name` is NOT NULL.
  //
  // Each handle costs the over-reach it always costs here, and each is counted
  // separately so an owner can see which one fired: a household shares a phone
  // (the reasoning the date-interest sweep records), and a name reaches a
  // namesake — which is why it goes through `buddyMemberNameMatch`, anchored on
  // word boundaries and refused below three word characters.
  const draftHandles: { predicate: string; match: SQL }[] = [];
  if (ctx.email) {
    draftHandles.push({
      predicate: "form_draft_address",
      match: sql`lower(field.value) = ${ctx.email.toLowerCase()}`,
    });
  }
  const draftPhoneDigits = erasablePhoneDigits(ctx.phone);
  if (draftPhoneDigits) {
    draftHandles.push({
      predicate: "form_draft_phone",
      match: sql`regexp_replace(field.value, '\\D', '', 'g') = ${draftPhoneDigits}`,
    });
  }
  const draftNameMatch = buddyMemberNameMatch(ctx.fullName);
  if (draftNameMatch) {
    draftHandles.push({
      predicate: "form_draft_name",
      match: sql`field.value ~* ${draftNameMatch}`,
    });
  }
  for (const handle of draftHandles) {
    const dropped = await tx
      .delete(formDrafts)
      .where(
        and(
          eq(formDrafts.shopId, shopId),
          // `jsonb_typeof` is inside the function argument rather than beside
          // it: Postgres does not promise to evaluate `and` left to right, so a
          // sibling guard would not stop `jsonb_each_text` being handed a
          // non-object — and that raises inside the one transaction the whole
          // erasure runs in, which would refuse every erasure this shop ever
          // asks for. Unreachable today (`draftableFields` only ever builds a
          // string record) and cheap to make unreachable by construction.
          sql`exists (
            select 1 from jsonb_each_text(
              case when jsonb_typeof(${formDrafts.fields}) = 'object'
                then ${formDrafts.fields} else '{}'::jsonb end
            ) as field(name, value)
            where ${handle.match}
          )`,
        ),
      )
      .returning({ id: formDrafts.id });
    logFuzzyMatch(ctx, handle.predicate, dropped.length);
  }
  return [];
}
