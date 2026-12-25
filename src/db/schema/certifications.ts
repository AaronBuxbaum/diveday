import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  date,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { CARD_KINDS } from "@/lib/certifications/card-kinds";
import { cardVerdictChecks } from "./card-verdict";
import { appNowTimestamp, sameShopKey } from "./columns";
import {
  certificationAgency,
  certificationLevel,
  certificationStatus,
  diveSpecialty,
  peopleWithRemoved,
  shops,
} from "./core";
import { tripsWithDeleted } from "./trips";

/**
 * **What a card is for.** `level` is a rung on the ladder, `specialty` a yes/no gate checked by
 * kind, never rank, and `nitrox` the card the fill gate reads. **Every read of `cards` names its
 * kind** unless it means every card: a level gate that read a nitrox row would admit a diver on
 * a card that says nothing of their rung.
 */
export const cardKind = pgEnum("card_kind", CARD_KINDS);

/**
 * **How a card was archived**: `staff` by hand (undoable briefly, `cardUndoRefusal`) or `system`
 * in favor of other evidence. A null on an archived row reads as `system`, so a forgetful writer
 * fails closed.
 */
export const cardDeletionKind = pgEnum("card_deletion_kind", ["staff", "system"]);

/**
 * An agency check's last verdict short of `match` (`judgeAgencyPage`); a code, never the page's words.
 */
export const agencyCheckVerdict = pgEnum("agency_check_verdict", [
  "level_unconfirmed",
  "limited_card",
  "junior_under_15",
  "namesake",
  "no_record",
  "several_records",
  "unreadable",
]);

export const cards = pgTable(
  "cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    kind: cardKind("kind").notNull(),
    agency: certificationAgency("agency").notNull(),
    /** The rung. Set exactly when `kind = 'level'`. */
    level: certificationLevel("level"),
    /** The specialty. Set exactly when `kind = 'specialty'`. */
    specialty: diveSpecialty("specialty"),
    /**
     * The card number, nullable only where the identifier check below allows: a pending
     * self-declaration, a shop-issued card, or a listed card at an agency that numbers each card. A
     * placeholder string would eventually be read as a number. RAID and GUE put EANx on the level
     * card, so a nitrox row may share the level card's number; the unique indexes are per kind.
     */
    identifier: text("identifier"),
    /**
     * **The number a diver typed about themselves**, apart from the shop's `identifier`, so a typed
     * number neither fails the sale on the unique index (and leaks whether it is on file) nor
     * withdraws the real diver's card form. Level cards only. **Never evidence**: the review still
     * types what is on the plastic.
     */
    declaredIdentifier: text("declared_identifier"),
    /**
     * **No expiry column, by decision** (ADR 20260821-a-card-does-not-expire).
     */
    status: certificationStatus("status").notNull().default("pending"),
    reviewNote: text("review_note"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    /**
     * Null on a card nobody at this shop has reviewed.
     */
    reviewedByPersonId: uuid("reviewed_by_person_id"),
    /**
     * **The agency's own page said so** (H-20261008-cert-check-extension, ADR
     * 20261008-cert-check-extension): the browser extension's check matched this diver and card.
     * `reviewNote` holds the agency's matching words. Undo clears it.
     */
    agencyCheckedAt: timestamp("agency_checked_at", { withTimezone: true }),
    /**
     * **The last agency check short of a match**: its code, when and by whom, so the next staffer
     * sees it was checked. The page's words, maybe a namesake's, are never kept. A match clears all
     * three.
     */
    agencyCheckVerdict: agencyCheckVerdict("agency_check_verdict"),
    agencyCheckVerdictAt: timestamp("agency_check_verdict_at", { withTimezone: true }),
    agencyCheckVerdictByPersonId: uuid("agency_check_verdict_by_person_id"),
    /**
     * Imported by the contact importer (ADR 20260724-import-verified-cards): lands `verified` with
     * `reviewedAt` null. A specialty card still waits for a confirm before it clears a gate
     * (ADR 20260725-import-specialty-cards): a spreadsheet cell is not a card sighting.
     */
    importedAt: timestamp("imported_at", { withTimezone: true }),
    importedFromLabel: text("imported_from_label"),
    /**
     * **A stranger typed this about themselves** on a public form (ADR 20260814-self-declared-cards).
     * Admission believes a pending one at the sale; readiness does not at the boat
     * (ADR 20260814-self-declared-cards), which says what verifying it needs.
     */
    selfDeclaredAt: timestamp("self_declared_at", { withTimezone: true }),
    /**
     * **This shop's instructor certified this diver on this session.** A level card lands `verified`
     * (ADR 20260824-shop-issued-certification-is-verified); a specialty or nitrox card lands `pending`
     * until a staffer sees it (ADR 20260827-shop-issued-specialty-cards-are-attested).
     */
    issuedByShopAt: timestamp("issued_by_shop_at", { withTimezone: true }),
    /**
     * Set only with `issuedByShopAt`; `set null` because the demo reset hard-deletes trips and the card
     * outlives them.
     */
    issuedFromTripId: uuid("issued_from_trip_id").references(() => tripsWithDeleted.id, {
      onDelete: "set null",
    }),
    /** Set only with `issuedByShopAt`. */
    issuedByPersonId: uuid("issued_by_person_id"),
    /**
     * **When the shop told the agency about this card**; issues nothing. Shop-issued cards only.
     */
    processedWithAgencyAt: timestamp("processed_with_agency_at", { withTimezone: true }),
    /** Set only with `processedWithAgencyAt`. */
    processedByPersonId: uuid("processed_by_person_id"),
    /**
     * **The level card whose agency check listed this card** (ADR 20261008-cert-check-extension).
     * Never on a level card. Undo of that check archives what it spawned; a numberless one is confirmed
     * by sighting, never one tap.
     */
    listedFromCertificationId: uuid("listed_from_certification_id").references(
      (): AnyPgColumn => cards.id,
    ),
    /**
     * A staff sighting of the card wording; null is unknown, not full. Level cards only.
     */
    juniorStatus: text("junior_status").$type<"junior" | "full">(),
    juniorStatusVerifiedAt: timestamp("junior_status_verified_at", { withTimezone: true }),
    juniorStatusVerifiedByPersonId: uuid("junior_status_verified_by_person_id"),
    /** Soft archive (ADR 20260719-crud-archive-semantics): kept for safety history, out of every read. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id"),
    /** {@link cardDeletionKind}. */
    deletionKind: cardDeletionKind("deletion_kind"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // Person first, so deleting a person probes this FK by index (`people-fk-indexes.test.ts`).
    index("cards_person_id_idx").on(table.personId),
    index("cards_shop_person_kind_idx").on(table.shopId, table.personId, table.kind),
    index("cards_junior_status_verifier_idx").on(table.juniorStatusVerifiedByPersonId),
    // Partial: almost no card is processed here.
    index("cards_processed_by_person_idx")
      .on(table.processedByPersonId)
      .where(sql`${table.processedByPersonId} is not null`),
    check(
      "cards_kind_shape",
      sql`(${table.kind} = 'level' and ${table.level} is not null and ${table.specialty} is null) or (${table.kind} = 'specialty' and ${table.specialty} is not null and ${table.level} is null) or (${table.kind} = 'nitrox' and ${table.level} is null and ${table.specialty} is null)`,
    ),
    check(
      "cards_declared_identifier_level_only",
      sql`${table.declaredIdentifier} is null or ${table.kind} = 'level'`,
    ),
    check(
      "cards_listed_from_not_level",
      sql`${table.listedFromCertificationId} is null or ${table.kind} <> 'level'`,
    ),
    check(
      "cards_junior_status_level_only",
      sql`${table.juniorStatus} is null or ${table.kind} = 'level'`,
    ),
    check(
      "cards_junior_status_valid",
      sql`${table.juniorStatus} is null or ${table.juniorStatus} in ('junior', 'full')`,
    ),
    check(
      "cards_junior_status_evidence",
      sql`(${table.juniorStatus} is null and ${table.juniorStatusVerifiedAt} is null and ${table.juniorStatusVerifiedByPersonId} is null) or (${table.juniorStatus} is not null and ${table.juniorStatusVerifiedAt} is not null and ${table.juniorStatusVerifiedByPersonId} is not null)`,
    ),
    check(
      "cards_processed_only_when_issued",
      sql`${table.processedWithAgencyAt} is null or ${table.issuedByShopAt} is not null`,
    ),
    ...cardVerdictChecks(table),
    // Live rows only, case-insensitive, so archiving frees a number. One index per kind: an agency
    // number identifies the diver, so a specialty is keyed on the specialty too
    // (ADR 20260725-import-specialty-cards).
    uniqueIndex("cards_level_shop_agency_identifier_unique")
      .on(table.shopId, table.agency, sql`lower(${table.identifier})`)
      .where(sql`${table.deletedAt} is null and ${table.kind} = 'level'`),
    uniqueIndex("cards_specialty_shop_agency_specialty_identifier_unique")
      .on(table.shopId, table.agency, table.specialty, sql`lower(${table.identifier})`)
      .where(sql`${table.deletedAt} is null and ${table.kind} = 'specialty'`),
    uniqueIndex("cards_nitrox_shop_agency_identifier_unique")
      .on(table.shopId, table.agency, sql`lower(${table.identifier})`)
      .where(sql`${table.deletedAt} is null and ${table.kind} = 'nitrox'`),
    // The rule the nullable `identifier` is worth: every row outside the column's exemptions has a
    // non-blank number. `is not null` leads because a CHECK passes on NULL.
    check(
      "cards_identifier_present_unless_unsighted",
      sql`(${table.identifier} is not null and length(btrim(${table.identifier}, E' \\t\\n\\r\\f\\v')) > 0) or (${table.selfDeclaredAt} is not null and (${table.status} = 'pending' or (${table.kind} = 'level' and ${table.agencyCheckedAt} is not null))) or (${table.issuedByShopAt} is not null and (${table.kind} = 'level' or ${table.status} = 'pending')) or (${table.listedFromCertificationId} is not null and ${table.kind} <> 'level' and ${table.status} = 'pending')`,
    ),
    sameShopKey(table.shopId, table.reviewedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.agencyCheckVerdictByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.issuedFromTripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.issuedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.processedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.juniorStatusVerifiedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.listedFromCertificationId, table),
    uniqueIndex("cards_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** Every staff sighting or correction stays until erasure. */
export const certificationJuniorReviews = pgTable(
  "certification_junior_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    certificationId: uuid("certification_id").notNull(),
    personId: uuid("person_id").notNull(),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    juniorStatus: text("junior_status").$type<"junior" | "full">().notNull(),
    recordedAt: appNowTimestamp("recorded_at").notNull(),
  },
  (table) => [
    index("certification_junior_reviews_person_idx").on(table.personId),
    index("certification_junior_reviews_recorder_idx").on(table.recordedByPersonId),
    index("certification_junior_reviews_card_idx").on(
      table.shopId,
      table.certificationId,
      table.recordedAt,
    ),
    check(
      "certification_junior_reviews_status_valid",
      sql`${table.juniorStatus} in ('junior', 'full')`,
    ),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.certificationId, cards, { onDelete: "cascade" }),
  ],
);

/**
 * A visit made **before DiveDay**, from the importer (ADR 20260725-import-prior-visits). Inert:
 * nothing reads it for a gate or report. Not a trip, so nothing is fabricated; `statusLabel` is the
 * source's word verbatim, as a booking is not a dive; `amountLabel` is text, never parsed or summed.
 */
export const priorVisits = pgTable(
  "prior_visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    /**
     * Shop-local date: an export gives a day, and a time would invent a trip.
     */
    visitedOn: date("visited_on", { mode: "string" }).notNull(),
    title: text("title"),
    /** Verbatim and unmapped. */
    statusLabel: text("status_label"),
    /** Never parsed, never summed. */
    amountLabel: text("amount_label"),
    sourceLabel: text("source_label"),
    sourceReference: text("source_reference"),
    /**
     * The re-import key (`priorVisitDedupeKey`), so a second import never doubles history.
     */
    dedupeKey: text("dedupe_key").notNull(),
    /** Every row here arrived by import. */
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("prior_visits_shop_person_idx").on(table.shopId, table.personId, table.visitedOn),
    uniqueIndex("prior_visits_shop_person_dedupe_unique").on(
      table.shopId,
      table.personId,
      table.dedupeKey,
    ),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);

export type Card = typeof cards.$inferSelect;
export type CardKind = Card["kind"];

/** A level card: the row `cards_kind_shape` guarantees when `kind = 'level'`. */
export type Certification = Card & {
  kind: "level";
  level: NonNullable<Card["level"]>;
  specialty: null;
};

/** A specialty card: the row `cards_kind_shape` guarantees when `kind = 'specialty'`. */
export type SpecialtyCertification = Card & {
  kind: "specialty";
  level: null;
  specialty: NonNullable<Card["specialty"]>;
};

/** A nitrox card: the row `cards_kind_shape` guarantees when `kind = 'nitrox'`. */
export type NitroxCertification = Card & { kind: "nitrox"; level: null; specialty: null };
