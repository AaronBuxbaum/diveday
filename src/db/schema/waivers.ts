import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { WAIVER_DELIVERY_CHANNELS } from "@/lib/waivers/delivery-channels";
import { draftShopAnswers, shopAnswers, shopQuestions } from "@/lib/waivers/waiver-shapes";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { emailCheck } from "./email-check";
import { jsonOf } from "./json";
import { notificationDeliveryStatus, notificationProviderStatus } from "./notifications";

/**
 * Versioned by insertion, never mutation; a record snapshots the text, so an archive cannot
 * alter signed history.
 */
export const waiverTemplates = pgTable(
  "waiver_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    title: text("title").notNull(),
    version: integer("version").notNull(),
    /**
     * Legal-term generation: advances only when the publisher says the edit changes what a diver
     * agreed to. Never inferred from a diff.
     */
    materialGeneration: integer("material_generation").notNull().default(1),
    body: text("body").notNull(),
    /**
     * **The shop's own questions on this version** (glossary *Shop question*), pinned by
     * `waiver_records.template_id`. They inform and never gate (`parseShopQuestions`).
     */
    questions: jsonOf("questions", shopQuestions).notNull().default([]),
    /** ADR 20260820-every-delete-is-soft. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // A shop has exactly one waiver: versions increment per shop, not per title.
    uniqueIndex("waiver_templates_shop_version_unique").on(table.shopId, table.version),
    uniqueIndex("waiver_templates_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** The accountable human assertion that a waiver version is (or is not) material. */
export const waiverMaterialityDecisions = pgTable(
  "waiver_materiality_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    templateId: uuid("template_id").notNull(),
    material: boolean("material").notNull(),
    actorPersonId: uuid("actor_person_id").notNull(),
    decidedAt: appNowTimestamp("decided_at").notNull(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    index("waiver_materiality_decisions_shop_idx").on(table.shopId, table.templateId),
    sameShopKey(table.shopId, table.actorPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.templateId, waiverTemplates),
  ],
);

/**
 * How a waiver link was handed over. `link` sent nothing, but records that the staffer passed it
 * on, so the record never reads "never sent".
 */
export const waiverDeliveryChannel = pgEnum("waiver_delivery_channel", WAIVER_DELIVERY_CHANNELS);

export const waiverRecordStatus = pgEnum("waiver_record_status", [
  "pending",
  "completed",
  "medical_review",
]);

/**
 * **Which kind of door a release was signed through**: a kind, never a link id, so erasure has
 * nothing here to chase.
 */
export const waiverSignedVia = pgEnum("waiver_signed_via", [
  "thread",
  "counter",
  "party_door",
  "release_link",
  "desk",
]);

export type WaiverSignedVia = (typeof waiverSignedVia.enumValues)[number];

/**
 * A completed medical questionnaire, pinned to the questionnaire id and version it answered so
 * signed evidence is never re-read by a later edit.
 */
const medicalAnswers = z.object({
  questionnaireId: z.string(),
  questionnaireVersion: z.number(),
  responses: z.record(z.string(), z.boolean()),
});
export type MedicalAnswers = z.infer<typeof medicalAnswers>;

/**
 * A minor's release guardian section as saved for later: strings as typed, never what the record
 * attests to.
 */
const draftGuardian = z.object({
  name: z.string().nullable(),
  relationship: z.string().nullable(),
  email: z.string().nullable(),
  /** Kept across a refusal, as `waiver_drafts.acknowledged` is. */
  acknowledged: z.boolean(),
});
export type DraftGuardian = z.infer<typeof draftGuardian>;

/**
 * One issued link, one row. Completed rows are immutable evidence.
 */
export const waiverRecords = pgTable(
  "waiver_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * Where the release was filed, when anywhere in particular; `personId` satisfies the sign-once
     * gate. Null for an imported record and a person-scoped paper release
     * (ADR 20260811-person-scoped-paper-waivers).
     */
    bookingId: uuid("booking_id"),
    /**
     * Denormalized from the booking: a current completed record satisfies the waiver gate on any of
     * the diver's bookings (`effectiveWaiverForBooking`).
     */
    personId: uuid("person_id").notNull(),
    templateId: uuid("template_id").notNull(),
    templateTitle: text("template_title").notNull(),
    templateVersion: integer("template_version").notNull(),
    /** Separate from the display version. */
    templateGeneration: integer("template_generation").notNull().default(1),
    templateBody: text("template_body").notNull(),
    status: waiverRecordStatus("status").notNull().default("pending"),
    /** Null for paper and imported records. */
    deliveryStatus: notificationDeliveryStatus("delivery_status"),
    deliveryProviderMessageId: text("delivery_provider_message_id"),
    deliveryProviderStatus: notificationProviderStatus("delivery_provider_status"),
    deliveryProviderStatusAt: timestamp("delivery_provider_status_at", { withTimezone: true }),
    deliveryError: text("delivery_error"),
    // The capability that opens a release holds its link and clock.
    startedAt: timestamp("started_at", { withTimezone: true }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    signedName: text("signed_name"),
    signatureMethod: text("signature_method"),
    /**
     * The staffer who attested a paper signature; null for the diver's own completion.
     */
    recordedByPersonId: uuid("recorded_by_person_id"),
    consentedAt: timestamp("consented_at", { withTimezone: true }),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    medicalAnswers: jsonOf("medical_answers", medicalAnswers),
    medicalReviewRequired: boolean("medical_review_required").notNull().default(false),
    /**
     * **A physician cleared this diver to dive, and staff recorded it.** Why:
     * `docs/engineering/code-notes/db-schema-waivers.md`, "medicalClearedAt".
     */
    medicalClearedAt: timestamp("medical_cleared_at", { withTimezone: true }),
    /** The accountable staff member. */
    medicalClearedByPersonId: uuid("medical_cleared_by_person_id"),
    /**
     * The physician's evaluation, re-stored through DiveDay's pipeline; optional. Destroyed by
     * erasure; the fact of the clearance survives.
     */
    medicalClearanceDocumentUrl: text("medical_clearance_document_url"),
    /**
     * **The day the physician evaluated the diver**, not the entry day: a clearance must post-date
     * the disclosure it answers (`recordMedicalClearance`), and a cleared release stands until the
     * earlier of a year from signing and a year from this (`isCompletedWaiverCurrent`).
     */
    medicalClearanceEvaluatedOn: date("medical_clearance_evaluated_on", { mode: "string" }),
    /**
     * The clinician who signed the evaluation. One of this and the document is required, or the
     * record says only that staff pressed a button.
     */
    medicalClearancePhysicianName: text("medical_clearance_physician_name"),
    /**
     * **The evaluation on file is the form the diver sent** (ADR 20261024-diver-sent-doctors-form);
     * every surface says so. Survives erasure with the fact.
     */
    medicalClearanceDocumentFromDiver: boolean("medical_clearance_document_from_diver")
      .notNull()
      .default(false),
    /**
     * **The physician answered no.** Why:
     * `docs/engineering/code-notes/db-schema-waivers.md`, "medicalClearanceDeclinedAt".
     */
    medicalClearanceDeclinedAt: timestamp("medical_clearance_declined_at", {
      withTimezone: true,
    }),
    /** The accountable staff member. */
    medicalClearanceDeclinedByPersonId: uuid("medical_clearance_declined_by_person_id"),
    /**
     * **The guardian's half of a minor's release** (ADR 20260907-guardian-co-signature): the diver's
     * signature block a second time, plus the relationship and how to reach them. Why:
     * `docs/engineering/code-notes/db-schema-waivers.md`, "guardianName".
     */
    guardianName: text("guardian_name"),
    guardianRelationship: text("guardian_relationship"),
    guardianEmail: text("guardian_email"),
    guardianSignatureMethod: text("guardian_signature_method"),
    guardianConsentedAt: timestamp("guardian_consented_at", { withTimezone: true }),
    guardianSignedAt: timestamp("guardian_signed_at", { withTimezone: true }),
    /**
     * **The guardian's address was erased on their own request** (H-20261007-guardian-email-erasure):
     * only `guardian_email` is nulled, and a verified release is re-sealed as version 4 so it reads
     * as redacted, not tampered.
     */
    guardianEmailErasedAt: timestamp("guardian_email_erased_at", { withTimezone: true }),
    guardianEmailErasedByPersonId: uuid("guardian_email_erased_by_person_id"),
    /**
     * **The shop's questions as asked, with the diver's answers**, built from the pinned template,
     * never the client; null when none was asked, never `[]`. Sealed only when not null, so older
     * seals verify. Informs, never gates; destroyed by erasure.
     */
    shopAnswers: jsonOf("shop_answers", shopAnswers),
    /**
     * **The medical alert for the crew** (glossary), the diver's own words (`readMedicalAlert`).
     * Informs and never gates. Sealed only when not null; read per `canReadMedicalAlert`; destroyed by
     * erasure.
     */
    medicalAlert: text("medical_alert"),
    /**
     * **The kind of door the signature came through** (`waiverSignedVia`), an evidence question a
     * deleted link cannot answer. Sealed only when not null; names nobody, so erasure keeps it.
     */
    signedVia: waiverSignedVia("signed_via"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /** HMAC over the signed metadata; null means imported or a seal someone removed. */
    integrityHash: text("integrity_hash"),
    integrityVersion: integer("integrity_version"),
    /**
     * **The seal's last verdict, cached** (`verifyWaiverIntegrity`) so the signature log can filter in
     * SQL. A cache, never the evidence: every reader recomputes. Outside the seal.
     */
    integrityValid: boolean("integrity_valid"),
    integrityCheckedAt: timestamp("integrity_checked_at", { withTimezone: true }),
    /**
     * Provenance for an imported record (ADR 20260724-import-waiver-acceptance); documents are
     * re-stored, never rendered from the raw URL.
     */
    importedFromLabel: text("imported_from_label"),
    importSourceDocumentUrl: text("import_source_document_url"),
    importSourceMedicalDocumentUrl: text("import_source_medical_document_url"),
    /**
     * Stripped of name, answers and documents by erasure (ADR 20260802-diver-data-erasure) and
     * re-sealed as version 2, which includes this stamp, so an erased release reads as erased, not
     * tampered.
     */
    anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
    /**
     * **The doctor's form the diver sent** (ADR 20261024-diver-sent-doctors-form), awaiting a
     * physician's answer; recording one empties it. Not evidence until then. Outside the seal and
     * export; destroyed by erasure.
     */
    diverMedicalFormUrl: text("diver_medical_form_url"),
    /** Kept after the file is gone: the fact, not the document. */
    diverMedicalFormSentAt: timestamp("diver_medical_form_sent_at", { withTimezone: true }),
    /** See `people.anonymized_by_person_id`. */
    anonymizedByPersonId: uuid("anonymized_by_person_id"),
    /**
     * Set when the release was refiled under another diver (a merge or a split). Sealed as version 3,
     * since `person_id` is sealed. Null on every record that never moved.
     */
    movedFromPersonId: uuid("moved_from_person_id"),
    movedAt: timestamp("moved_at", { withTimezone: true }),
    movedByPersonId: uuid("moved_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // Person first, so deleting a person probes this FK by index (`people-fk-indexes.test.ts`).
    index("waiver_records_person_id_idx").on(table.personId),
    uniqueIndex("waiver_records_booking_live_unique")
      .on(table.bookingId)
      .where(sql`${table.bookingId} is not null and ${table.supersededAt} is null`),
    check(
      "waiver_records_status_matches_referral",
      sql`(${table.status} <> 'completed' or not ${table.medicalReviewRequired})
        and (${table.status} <> 'medical_review' or ${table.medicalReviewRequired})`,
    ),
    check(
      "waiver_records_diver_signature_whole",
      sql`(${table.status} in ('completed', 'medical_review')) = (${table.signedAt} is not null)
        and (${table.signedAt} is null) = (${table.consentedAt} is null)
        and (${table.signedAt} is null) = (${table.signatureMethod} is null)
        and (${table.signedAt} is null) = (${table.completedAt} is null)`,
    ),
    check(
      "waiver_records_integrity_pair",
      sql`(${table.integrityHash} is null) = (${table.integrityVersion} is null)`,
    ),
    index("waiver_records_shop_status_idx").on(table.shopId, table.status),
    index("waiver_records_shop_person_status_idx").on(table.shopId, table.personId, table.status),
    // An answer carries an accountable staffer; a clearance and a refusal never share a row.
    check(
      "waiver_records_medical_clearance_attributed",
      sql`(${table.medicalClearedAt} is null) = (${table.medicalClearedByPersonId} is null)
        and (${table.medicalClearanceDeclinedAt} is null) = (${table.medicalClearanceDeclinedByPersonId} is null)
        and (${table.medicalClearedAt} is null or ${table.medicalClearanceDeclinedAt} is null)
        and (${table.medicalClearanceDocumentUrl} is null
          or ${table.medicalClearedAt} is not null
          or ${table.medicalClearanceDeclinedAt} is not null)`,
    ),
    // Keyed on `medical_review_required`, the fact about the answers, not the lifecycle.
    check(
      "waiver_records_medical_clearance_needs_referral",
      sql`(${table.medicalClearedAt} is null and ${table.medicalClearanceDeclinedAt} is null)
        or ${table.medicalReviewRequired}`,
    ),
    // An answer carries the evaluation day and its document or physician, except after an erasure,
    // which destroys both and must not fail this check.
    check(
      "waiver_records_medical_clearance_evidenced",
      sql`(${table.medicalClearedAt} is null and ${table.medicalClearanceDeclinedAt} is null)
        or ${table.anonymizedAt} is not null or (
        ${table.medicalClearanceEvaluatedOn} is not null
        and (${table.medicalClearanceDocumentUrl} is not null
          or ${table.medicalClearancePhysicianName} is not null))`,
    ),
    // A diver-sent form is only for a referral and is gone once an answer is recorded.
    check(
      "waiver_records_clearance_document_from_diver",
      sql`not ${table.medicalClearanceDocumentFromDiver}
        or ${table.medicalClearanceDocumentUrl} is not null
        or ${table.anonymizedAt} is not null`,
    ),
    check(
      "waiver_records_diver_medical_form_held",
      sql`${table.diverMedicalFormUrl} is null or (
        ${table.diverMedicalFormSentAt} is not null
        and ${table.medicalReviewRequired}
        and ${table.medicalClearedAt} is null
        and ${table.medicalClearanceDeclinedAt} is null)`,
    ),
    emailCheck("waiver_records_guardian_email_canonical", table.guardianEmail),
    // An erased address stays erased (H-20261007-guardian-email-erasure).
    check(
      "waiver_records_guardian_email_erased_stays_erased",
      sql`${table.guardianEmailErasedAt} is null or ${table.guardianEmail} is null`,
    ),
    // A verdict is one act with two facts: what the check said and when.
    check(
      "waiver_records_integrity_verdict_whole",
      sql`(${table.integrityValid} is null) = (${table.integrityCheckedAt} is null)`,
    ),
    index("waiver_records_integrity_checked_idx")
      .on(table.integrityCheckedAt)
      .where(sql`${table.integrityHash} is not null and ${table.integrityVersion} is not null`),
    check(
      "waiver_records_guardian_signature_whole",
      sql`(${table.guardianSignedAt} is null) = (${table.guardianConsentedAt} is null)
        and (${table.guardianSignedAt} is null) = (${table.guardianSignatureMethod} is null)
        and (${table.guardianSignedAt} is null) = (${table.guardianRelationship} is null)`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.medicalClearedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.medicalClearanceDeclinedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.guardianEmailErasedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.anonymizedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.movedFromPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.movedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.templateId, waiverTemplates),
    uniqueIndex("waiver_records_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **Which door saved a draft**.
 */
export const waiverDraftDoor = pgEnum("waiver_draft_door", ["thread", "counter", "release"]);

export type WaiverDraftDoor = (typeof waiverDraftDoor.enumValues)[number];

/**
 * **What one door typed into a release before signing**: each door keeps its own draft, never
 * merged. `link_id` has no FK: it is only compared with a live link's id. Unsubmitted state, never
 * evidence: never sealed or exported, and deleted on signing, a link move and erasure.
 */
export const waiverDrafts = pgTable(
  "waiver_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    waiverRecordId: uuid("waiver_record_id").notNull(),
    door: waiverDraftDoor("door").notNull(),
    linkId: uuid("link_id"),
    signerName: text("signer_name"),
    acknowledged: boolean("acknowledged").notNull().default(false),
    medicalAnswers: jsonOf("medical_answers", medicalAnswers),
    /** As typed, unvalidated. */
    guardian: jsonOf("guardian", draftGuardian),
    /** Re-validated on load. */
    shopAnswers: jsonOf("shop_answers", draftShopAnswers),
    medicalAlert: text("medical_alert"),
    savedAt: appNowTimestamp("saved_at").notNull(),
  },
  (table) => [
    unique("waiver_drafts_door_unique")
      .on(table.waiverRecordId, table.door, table.linkId)
      .nullsNotDistinct(),
    index("waiver_drafts_shop_idx").on(table.shopId),
    check(
      "waiver_drafts_link_matches_door",
      sql`(${table.door} = 'thread') = (${table.linkId} is null)`,
    ),
    sameShopKey(table.shopId, table.waiverRecordId, waiverRecords, { onDelete: "cascade" }),
  ],
);

export type WaiverDraft = typeof waiverDrafts.$inferSelect;

export const MAX_WAIVER_SEAL_ACKNOWLEDGEMENT_NOTE = 1000;

/**
 * **A broken seal someone looked into**, appended and never edited; outside `waiver_records` so
 * an edited row cannot write its own all-clear. `state_digest` pins the release, so an edit after
 * the acknowledgement rings again.
 */
export const waiverSealAcknowledgements = pgTable(
  "waiver_seal_acknowledgements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    waiverRecordId: uuid("waiver_record_id").notNull(),
    stateDigest: text("state_digest").notNull(),
    note: text("note").notNull(),
    acknowledgedByPersonId: uuid("acknowledged_by_person_id").notNull(),
    acknowledgedAt: appNowTimestamp("acknowledged_at").notNull(),
  },
  (table) => [
    index("waiver_seal_acknowledgements_record_idx").on(table.shopId, table.waiverRecordId),
    index("waiver_seal_acknowledgements_by_idx").on(table.acknowledgedByPersonId),
    check(
      "waiver_seal_acknowledgements_note_length",
      sql`length(btrim(${table.note})) > 0 and length(${table.note}) <= ${sql.raw(String(MAX_WAIVER_SEAL_ACKNOWLEDGEMENT_NOTE))}`,
    ),
    sameShopKey(table.shopId, table.acknowledgedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.waiverRecordId, waiverRecords),
  ],
);

/**
 * One row per record per channel, holding that channel's current state. Why:
 * `docs/engineering/code-notes/db-schema-waivers.md`, "waiverDeliveries".
 */
export const waiverDeliveries = pgTable(
  "waiver_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    waiverRecordId: uuid("waiver_record_id").notNull(),
    channel: waiverDeliveryChannel("channel").notNull(),
    status: notificationDeliveryStatus("status").notNull(),
    providerMessageId: text("provider_message_id"),
    /** Null until a delivery webhook reports. */
    providerStatus: notificationProviderStatus("provider_status"),
    providerStatusAt: timestamp("provider_status_at", { withTimezone: true }),
    detail: text("detail"),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // The upsert's conflict target: current state, not history.
    uniqueIndex("waiver_deliveries_record_channel_unique").on(table.waiverRecordId, table.channel),
    index("waiver_deliveries_provider_message_idx").on(table.providerMessageId),
    index("waiver_deliveries_shop_record_idx").on(table.shopId, table.waiverRecordId),
    sameShopKey(table.shopId, table.waiverRecordId, waiverRecords),
  ],
);

export type WaiverRecord = typeof waiverRecords.$inferSelect;
