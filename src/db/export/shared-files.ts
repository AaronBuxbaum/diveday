import type { CsvValue } from "@/lib/records/export";
import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import type { DiverExportContext } from "./diver-context";
import type { ShopExportContext } from "./shop-context";
import type { ExportFileSpec } from "./tables";

/**
 * **The files both bundles write, each declared once** (ADR
 * 20260722-full-shop-export, ADR 20260824-diver-record-export).
 *
 * A table the shop bundle exports and a diver's own bundle also answers with
 * is one spec here: one column list, in the shop file's order, where every
 * column says which bundle writes it —
 *
 * - `"both"`: the diver's bundle carries it too. Its value reads only what
 *   both contexts hold (`ShopExportContext | DiverExportContext`), so it is
 *   computed the same way for the shop and for the diver.
 * - `"shop"`: the shop's alone — another person's id, a staff-only note, a
 *   foreign key into a file the diver does not get.
 * - `"diver"`: the diver's alone, in place of a shop column it answers for
 *   (a reviewer's *name* where the shop file carries their id).
 *
 * The scope is required, so a column added here is a decision about the
 * diver's bundle at the moment it is added, never a silent omission. Rows come from each bundle's
 * own loader —
 * `loadShopExportContext` reads the shop, `loadDiverExportContext` reads only
 * what is this diver's — so the spec decides columns, never which rows.
 *
 * `SHOP_EXPORT_FILES` and `DIVER_EXPORT_FILES` place each spec at its file's
 * position in their bundle through `shopFile` and `diverFile`. Files only one
 * bundle writes stay in that bundle's own list.
 */

type ScopedColumn<Row> =
  | {
      header: string;
      in: "both";
      value: (row: Row, context: ShopExportContext | DiverExportContext) => CsvValue;
    }
  | { header: string; in: "shop"; value: (row: Row, context: ShopExportContext) => CsvValue }
  | { header: string; in: "diver"; value: (row: Row, context: DiverExportContext) => CsvValue };

/** One row of a shop-context list, by the list's name. */
export type ShopRow<K extends keyof ShopExportContext> =
  ShopExportContext[K] extends readonly (infer Row)[] ? Row : never;

export type SharedExportFile<Row> = {
  file: string;
  columns: readonly ScopedColumn<Row>[];
  shop: { rows: (context: ShopExportContext) => readonly Row[]; note: string };
  diver: { rows: (context: DiverExportContext) => readonly Row[]; note: string };
};

export function sharedFile<Row>(spec: SharedExportFile<Row>): SharedExportFile<Row> {
  return spec;
}

/** The shop bundle's file: every column but the diver-only ones. */
export function shopFile<Row>(spec: SharedExportFile<Row>): ExportFileSpec<ShopExportContext> {
  const columns = spec.columns.filter((column) => column.in !== "diver");
  return {
    file: spec.file,
    header: columns.map((column) => column.header),
    rows: (context) =>
      spec.shop.rows(context).map((row) => {
        const cells: CsvValue[] = [];
        for (const column of spec.columns) {
          if (column.in !== "diver") cells.push(column.value(row, context));
        }
        return cells;
      }),
    note: spec.shop.note,
  };
}

/** A diver's own file: every column but the shop-only ones. */
export function diverFile<Row>(spec: SharedExportFile<Row>): ExportFileSpec<DiverExportContext> {
  const columns = spec.columns.filter((column) => column.in !== "shop");
  return {
    file: spec.file,
    header: columns.map((column) => column.header),
    rows: (context) =>
      spec.diver.rows(context).map((row) => {
        const cells: CsvValue[] = [];
        for (const column of spec.columns) {
          if (column.in !== "shop") cells.push(column.value(row, context));
        }
        return cells;
      }),
    note: spec.diver.note,
  };
}

/** A person's name when there is a person, and nothing when there is not. */
export function nameOf(
  personName: ReadonlyMap<string, string>,
  personId: string | null | undefined,
) {
  return personId ? personName.get(personId) : null;
}

/**
 * Every card the shop holds, of every kind, in one file: `kind`
 * says whether a row is a level, specialty or nitrox card, and `level` or
 * `specialty` carries the rung or the specialty. Every provenance stamp travels
 * for every kind, so a file read back cannot launder one kind of card into
 * another.
 */
export const CARDS_CSV = sharedFile<ShopRow<"cardRows">>({
  file: "cards.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "kind", in: "both", value: (row) => row.kind },
    { header: "agency", in: "both", value: (row) => row.agency },
    { header: "level", in: "both", value: (row) => row.level },
    { header: "specialty", in: "both", value: (row) => row.specialty },
    { header: "identifier", in: "both", value: (row) => row.identifier },
    // The number the *diver* typed, which is never the number above: one
    // is a claim and one is what the shop holds, and a file that
    // merged them would launder the first into the second on the way
    // back in.
    { header: "declared_identifier", in: "both", value: (row) => row.declaredIdentifier },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "junior_status", in: "both", value: (row) => row.juniorStatus },
    { header: "junior_status_verified_at", in: "both", value: (row) => row.juniorStatusVerifiedAt },
    {
      header: "junior_status_verified_by_person_id",
      in: "shop",
      value: (row) => row.juniorStatusVerifiedByPersonId,
    },
    {
      header: "junior_status_verified_by_name",
      in: "diver",
      value: (row, { personName }) =>
        row.juniorStatusVerifiedByPersonId
          ? personName.get(row.juniorStatusVerifiedByPersonId)
          : null,
    },
    // Staff-typed (or the agency's words), and free text can name another
    // diver: the shop's file only.
    { header: "review_note", in: "shop", value: (row) => row.reviewNote },
    { header: "reviewed_at", in: "both", value: (row) => row.reviewedAt },
    {
      header: "reviewed_by_name",
      in: "diver",
      value: (row, { personName }) =>
        row.reviewedByPersonId ? personName.get(row.reviewedByPersonId) : null,
    },
    { header: "reviewed_by_person_id", in: "shop", value: (row) => row.reviewedByPersonId },
    // Set when the review was the agency's own page, read through the
    // DiveDay browser extension (H-20261008-cert-check-extension); review_note then holds its words.
    { header: "agency_checked_at", in: "both", value: (row) => row.agencyCheckedAt },
    // Provenance from the contact importer (ADR 20260724-import-verified-cards):
    // a non-null imported_at is the definitive "this card was migrated, not
    // carded on sight" marker, permanent even after a staff confirm.
    { header: "imported_at", in: "both", value: (row) => row.importedAt },
    { header: "imported_from_label", in: "both", value: (row) => row.importedFromLabel },
    // The weaker sibling of imported_at, and it travels for the same
    // reason: a non-null self_declared_at means the level came off a
    // public opt-in the diver filled in themselves, with no card
    // sighted. Dropping it from the export would launder a claim into
    // an ordinary card the moment the file is read back.
    { header: "self_declared_at", in: "both", value: (row) => row.selfDeclaredAt },
    // A third provenance, alongside imported_at and self_declared_at
    // above: a non-null issued_by_shop_at means this shop's own
    // instructor certified the diver from a course session's roster
    //, never a captured or self-declared card.
    // issued_from_trip_id names that session; issued_by_person_id
    // names the instructor. Same reasoning as the other two
    // provenance stamps — dropping any of the three from the export
    // would launder one kind of card into another on the way back in.
    { header: "issued_by_shop_at", in: "shop", value: (row) => row.issuedByShopAt },
    { header: "issued_from_trip_id", in: "shop", value: (row) => row.issuedFromTripId },
    { header: "issued_by_person_id", in: "shop", value: (row) => row.issuedByPersonId },
    // What the card's last agency check came to short of a match, a code,
    // and who ran it when (extension-certs-12): the shop's own working note.
    { header: "agency_check_verdict", in: "shop", value: (row) => row.agencyCheckVerdict },
    { header: "agency_check_verdict_at", in: "shop", value: (row) => row.agencyCheckVerdictAt },
    {
      header: "agency_check_verdict_by_person_id",
      in: "shop",
      value: (row) => row.agencyCheckVerdictByPersonId,
    },
    // The shop's own record that it told the agency.
    {
      header: "processed_with_agency_at",
      in: "shop",
      value: (row) => row.processedWithAgencyAt,
    },
    { header: "processed_by_person_id", in: "shop", value: (row) => row.processedByPersonId },
    // The level card whose agency check listed this specialty or nitrox card
    // (layer 3 of ADR 20261008-cert-check-extension): review_note then holds
    // the agency's words, not a staffer's.
    {
      header: "listed_from_certification_id",
      in: "shop",
      value: (row) => row.listedFromCertificationId,
    },
    { header: "deleted_at", in: "both", value: (row) => row.deletedAt },
    { header: "deleted_by_person_id", in: "shop", value: (row) => row.deletedByPersonId },
    // Whether a staffer deleted it or DiveDay set it aside.
    { header: "deletion_kind", in: "shop", value: (row) => row.deletionKind },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ cardRows }) => cardRows,
    note: EXPORT_FILE_NOTES["cards.csv"],
  },
  diver: {
    rows: ({ cardRows }) => cardRows,
    note: "Every card this shop holds on file (level, specialty, and nitrox), with its verification status.",
  },
});

export const CERTIFICATION_JUNIOR_REVIEWS_CSV = sharedFile<ShopRow<"juniorReviewRows">>({
  file: "certification_junior_reviews.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "certification_id", in: "both", value: (row) => row.certificationId },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    { header: "recorded_by_person_id", in: "shop", value: (row) => row.recordedByPersonId },
    {
      header: "recorded_by_name",
      in: "diver",
      value: (row, { personName }) => personName.get(row.recordedByPersonId),
    },
    { header: "junior_status", in: "both", value: (row) => row.juniorStatus },
    { header: "recorded_at", in: "both", value: (row) => row.recordedAt },
  ],
  shop: {
    rows: ({ juniorReviewRows }) => juniorReviewRows,
    note: EXPORT_FILE_NOTES["certification_junior_reviews.csv"],
  },
  diver: {
    rows: ({ juniorReviewRows }) => juniorReviewRows,
    note: EXPORT_FILE_NOTES["certification_junior_reviews.csv"],
  },
});

export const STAFF_CREDENTIALS_CSV = sharedFile<ShopRow<"staffCredentialRows">>({
  file: "staff_credentials.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "kind", in: "both", value: (row) => row.kind },
    { header: "name", in: "both", value: (row) => row.name },
    { header: "issuing_body", in: "both", value: (row) => row.issuingBody },
    { header: "identifier", in: "both", value: (row) => row.identifier },
    { header: "issued_at", in: "both", value: (row) => row.issuedAt },
    { header: "renews_at", in: "both", value: (row) => row.renewsAt },
    { header: "status", in: "both", value: (row) => row.status },
    // Staff-typed free text, which can name somebody else.
    { header: "review_note", in: "shop", value: (row) => row.reviewNote },
    { header: "reviewed_at", in: "both", value: (row) => row.reviewedAt },
    { header: "reviewed_by_person_id", in: "shop", value: (row) => row.reviewedByPersonId },
    { header: "deleted_at", in: "both", value: (row) => row.deletedAt },
    { header: "deleted_by_person_id", in: "shop", value: (row) => row.deletedByPersonId },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
    { header: "updated_at", in: "both", value: (row) => row.updatedAt },
    { header: "revision", in: "shop", value: (row) => row.revision },
  ],
  shop: {
    rows: ({ staffCredentialRows }) => staffCredentialRows,
    note: EXPORT_FILE_NOTES["staff_credentials.csv"],
  },
  diver: {
    rows: ({ staffCredentialRows }) => staffCredentialRows,
    note: "This person's own pro cards on file as staff: ratings, insurance, and safety credentials, with their renewal dates.",
  },
});

// The two-way inbox (ADR 20260907-two-way-inbox): what a diver sent the shop.
// Diver: the machine-read columns (sender vouching, spam flag, the assists'
// Diver: intent, language and translation) are DiveDay's reading of the
// Diver: message, not the diver's words, so they stay in the shop's file.
export const INBOUND_MESSAGES_CSV = sharedFile<ShopRow<"inboundMessageRows">>({
  file: "inbound_messages.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => nameOf(personName, row.personId),
    },
    { header: "channel", in: "both", value: (row) => row.channel },
    { header: "from_address", in: "both", value: (row) => row.fromAddress },
    { header: "subject", in: "both", value: (row) => row.subject },
    { header: "body", in: "both", value: (row) => row.body },
    { header: "media_count", in: "both", value: (row) => row.mediaCount },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "keyword_intent", in: "both", value: (row) => row.keywordIntent },
    { header: "received_at", in: "both", value: (row) => row.receivedAt },
    { header: "answered_at", in: "both", value: (row) => row.answeredAt },
    { header: "provider_message_id", in: "shop", value: (row) => row.providerMessageId },
    { header: "sender_authenticated", in: "shop", value: (row) => row.senderAuthenticated },
    { header: "spam_flagged", in: "shop", value: (row) => row.spamFlagged },
    { header: "assist_intent", in: "shop", value: (row) => row.assistIntent },
    { header: "assist_urgent", in: "shop", value: (row) => row.assistUrgent },
    { header: "assist_language", in: "shop", value: (row) => row.assistLanguage },
    { header: "assist_translation", in: "shop", value: (row) => row.assistTranslation },
    { header: "assist_translated_to", in: "shop", value: (row) => row.assistTranslatedTo },
    { header: "deleted_at", in: "both", value: (row) => row.deletedAt },
    { header: "created_at", in: "shop", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ inboundMessageRows }) => inboundMessageRows,
    note: EXPORT_FILE_NOTES["inbound_messages.csv"],
  },
  diver: {
    rows: ({ inboundMessageRows }) => inboundMessageRows,
    note: "Every message this diver sent the shop, by email, text, or WhatsApp, in the words they wrote. A row with deleted_at is one the shop took off its inbox.",
  },
});

// What the shop wrote back. `sent_by` is blank when DiveDay answered for the
// shop (a keyword confirmation), never a made-up name.
export const STAFF_REPLIES_CSV = sharedFile<ShopRow<"staffReplyRows">>({
  file: "staff_replies.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => nameOf(personName, row.personId),
    },
    { header: "inbound_message_id", in: "both", value: (row) => row.inboundMessageId },
    { header: "channel", in: "both", value: (row) => row.channel },
    { header: "to_address", in: "both", value: (row) => row.toAddress },
    { header: "body", in: "both", value: (row) => row.body },
    { header: "locale", in: "both", value: (row) => row.locale },
    { header: "sent_by_person_id", in: "shop", value: (row) => row.sentByPersonId },
    {
      header: "sent_by_name",
      in: "both",
      value: (row, { personName }) =>
        row.sentByPersonId ? personName.get(row.sentByPersonId) : null,
    },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "provider_message_id", in: "shop", value: (row) => row.providerMessageId },
    { header: "send_error_code", in: "shop", value: (row) => row.sendErrorCode },
    { header: "send_error", in: "shop", value: (row) => row.sendError },
    { header: "sent_at", in: "both", value: (row) => row.sentAt },
    { header: "deleted_at", in: "both", value: (row) => row.deletedAt },
    { header: "created_at", in: "shop", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ staffReplyRows }) => staffReplyRows,
    note: EXPORT_FILE_NOTES["staff_replies.csv"],
  },
  diver: {
    rows: ({ staffReplyRows }) => staffReplyRows,
    note: "Every reply the shop sent this diver, in the words that went out, and who sent it. A blank sent_by_name means DiveDay answered for the shop.",
  },
});

// Found aboard (batch 4, J2). Diver: the crew's note is the item's description
// Diver: ("blue mask, seat 4"), the diver's own belonging; who found and
// Diver: returned it is staff handling and stays in the shop's file.
export const LOST_ITEMS_CSV = sharedFile<ShopRow<"lostItemRows">>({
  file: "lost_items.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "trip_id", in: "both", value: (row) => row.tripId },
    {
      header: "trip_title",
      in: "both",
      value: (row, { tripTitle }) => tripTitle.get(row.tripId),
    },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => nameOf(personName, row.personId),
    },
    { header: "description", in: "both", value: (row) => row.description },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "recorded_by_person_id", in: "shop", value: (row) => row.recordedByPersonId },
    {
      header: "recorded_by_name",
      in: "shop",
      value: (row, { personName }) =>
        row.recordedByPersonId ? personName.get(row.recordedByPersonId) : null,
    },
    { header: "resolved_at", in: "both", value: (row) => row.resolvedAt },
    { header: "resolved_by_person_id", in: "shop", value: (row) => row.resolvedByPersonId },
    { header: "told_at", in: "both", value: (row) => row.toldAt },
    { header: "told_channel", in: "both", value: (row) => row.toldChannel },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
    { header: "updated_at", in: "shop", value: (row) => row.updatedAt },
  ],
  shop: {
    rows: ({ lostItemRows }) => lostItemRows,
    note: EXPORT_FILE_NOTES["lost_items.csv"],
  },
  diver: {
    rows: ({ lostItemRows }) => lostItemRows,
    note: "Things the crew found aboard with this diver's name on them, whether each went back or was let go, and when the shop told them. The shop clears these 90 days after they go home.",
  },
});

// Shop: History the shop brought in from its previous system
// Shop: (ADR 20260725-import-prior-visits). In the bundle because a shop's
// Shop: own history is its own to take back out, and out of the operational
// Shop: files because that is exactly what it never was.
export const PRIOR_VISITS_CSV = sharedFile<ShopRow<"priorVisitRows">>({
  file: "prior_visits.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "visited_on", in: "both", value: (row) => row.visitedOn },
    { header: "title", in: "both", value: (row) => row.title },
    { header: "status_label", in: "both", value: (row) => row.statusLabel },
    { header: "amount_label", in: "both", value: (row) => row.amountLabel },
    { header: "source_label", in: "both", value: (row) => row.sourceLabel },
    { header: "source_reference", in: "shop", value: (row) => row.sourceReference },
    { header: "imported_at", in: "both", value: (row) => row.importedAt },
  ],
  shop: {
    rows: ({ priorVisitRows }) => priorVisitRows,
    note: EXPORT_FILE_NOTES["prior_visits.csv"],
  },
  diver: {
    rows: ({ priorVisitRows }) => priorVisitRows,
    note: "Visit history the shop imported from its previous system for this diver.",
  },
});

// Shop: Separate source evidence, deliberately not folded into orders.csv:
// Shop: an old processor's receipt or Stripe reference is not a DiveDay
// Shop: invoice. The export keeps the source row portable without making
// Shop: the next system mistake it for a live payment.
export const IMPORTED_PAYMENT_HISTORY_CSV = sharedFile<ShopRow<"importedPaymentHistoryRows">>({
  file: "imported_payment_history.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "occurred_on", in: "both", value: (row) => row.occurredOn },
    { header: "direction", in: "both", value: (row) => row.direction },
    { header: "title", in: "both", value: (row) => row.title },
    { header: "status_label", in: "both", value: (row) => row.statusLabel },
    { header: "amount_label", in: "both", value: (row) => row.amountLabel },
    { header: "amount_cents", in: "both", value: (row) => row.amountCents },
    { header: "currency", in: "both", value: (row) => row.currency },
    { header: "payment_reference", in: "shop", value: (row) => row.paymentReference },
    { header: "receipt_reference", in: "shop", value: (row) => row.receiptReference },
    { header: "receipt_document_url", in: "shop", value: (row) => row.receiptDocumentUrl },
    { header: "source_label", in: "shop", value: (row) => row.sourceLabel },
    { header: "source_reference", in: "shop", value: (row) => row.sourceReference },
    { header: "stripe_reference", in: "shop", value: (row) => row.stripeReference },
    { header: "imported_at", in: "both", value: (row) => row.importedAt },
  ],
  shop: {
    rows: ({ importedPaymentHistoryRows }) => importedPaymentHistoryRows,
    note: EXPORT_FILE_NOTES["imported_payment_history.csv"],
  },
  diver: {
    rows: ({ importedPaymentHistoryRows }) => importedPaymentHistoryRows,
    note: "Payment source history the shop imported from its previous system for this diver.",
  },
});

export const NOTIFICATION_DELIVERIES_CSV = sharedFile<ShopRow<"notificationRows">>({
  file: "notification_deliveries.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    {
      header: "person_id",
      in: "shop",
      value: (row, { bookingPerson }) => bookingPerson.get(row.bookingId) ?? null,
    },
    {
      header: "person_name",
      in: "shop",
      value: (row, { bookingPerson, personName }) =>
        nameOf(personName, bookingPerson.get(row.bookingId)),
    },
    { header: "kind", in: "both", value: (row) => row.kind },
    { header: "channel", in: "both", value: (row) => row.channel },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "provider_message_id", in: "shop", value: (row) => row.providerMessageId },
    { header: "provider_status", in: "both", value: (row) => row.providerStatus },
    { header: "provider_status_at", in: "shop", value: (row) => row.providerStatusAt },
    { header: "provider_detail", in: "shop", value: (row) => row.providerDetail },
    { header: "send_http_status", in: "shop", value: (row) => row.sendHttpStatus },
    { header: "send_error_code", in: "shop", value: (row) => row.sendErrorCode },
    { header: "send_error", in: "shop", value: (row) => row.sendError },
    { header: "attempted_at", in: "both", value: (row) => row.attemptedAt },
    { header: "superseded_at", in: "both", value: (row) => row.supersededAt },
    { header: "created_at", in: "shop", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ notificationRows }) => notificationRows,
    note: EXPORT_FILE_NOTES["notification_deliveries.csv"],
  },
  diver: {
    rows: ({ notificationRows }) => notificationRows,
    note: "Whether this diver actually got each message the shop sent them — confirmation, waiver request, reminder, recap.",
  },
});

// Diver: description is staff-typed free text (the invoice form's own note
// Diver: field) and dropped for the same reason internal_notes and
// Diver: activity_events are — see the module docblock.
export const ORDERS_CSV = sharedFile<ShopRow<"orderRows">>({
  file: "orders.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => (row.personId ? personName.get(row.personId) : null),
    },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "created_by_person_id", in: "shop", value: (row) => row.createdByPersonId },
    {
      header: "created_by_name",
      in: "both",
      value: (row, { personName }) =>
        row.createdByPersonId ? personName.get(row.createdByPersonId) : null,
    },
    { header: "source", in: "both", value: (row) => row.source },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "collection", in: "both", value: (row) => row.collection },
    { header: "room_number", in: "both", value: (row) => row.roomNumber },
    { header: "room_hotel", in: "both", value: (row) => row.roomHotel },
    { header: "currency", in: "both", value: (row) => row.currency },
    { header: "total_cents", in: "both", value: (row) => row.totalCents },
    { header: "pass_through_cents", in: "shop", value: (row) => row.passThroughCents },
    { header: "tax_cents", in: "shop", value: (row) => row.taxCents },
    { header: "tax_inclusive", in: "shop", value: (row) => row.taxInclusive },
    { header: "tip_cents", in: "both", value: (row) => row.tipCents },
    {
      header: "counter_receipt",
      in: "shop",
      value: (row) => (row.counterReceipt ? JSON.stringify(row.counterReceipt) : null),
    },
    { header: "amount_paid_cents", in: "both", value: (row) => row.amountPaidCents },
    { header: "refunded_cents", in: "both", value: (row) => row.refundedCents },
    { header: "description", in: "shop", value: (row) => row.description },
    { header: "stripe_invoice_id", in: "shop", value: (row) => row.stripeInvoiceId },
    { header: "hosted_invoice_url", in: "shop", value: (row) => row.hostedInvoiceUrl },
    { header: "invoice_pdf_url", in: "shop", value: (row) => row.invoicePdfUrl },
    { header: "finalized_at", in: "shop", value: (row) => row.finalizedAt },
    { header: "paid_at", in: "both", value: (row) => row.paidAt },
    { header: "voided_at", in: "shop", value: (row) => row.voidedAt },
    { header: "refunded_at", in: "both", value: (row) => row.refundedAt },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
    { header: "updated_at", in: "shop", value: (row) => row.updatedAt },
  ],
  shop: { rows: ({ orderRows }) => orderRows, note: EXPORT_FILE_NOTES["orders.csv"] },
  diver: { rows: ({ orderRows }) => orderRows, note: "Orders this shop issued to this diver." },
});

// Diver: description is also staff-typed free text on this form; the same
// Diver: exclusion, same reason.
export const ORDER_LINE_ITEMS_CSV = sharedFile<ShopRow<"orderLineRows">>({
  file: "order_line_items.csv",
  columns: [
    { header: "order_id", in: "both", value: (row) => row.orderId },
    { header: "kind", in: "both", value: (row) => row.kind },
    { header: "description", in: "shop", value: (row) => row.description },
    { header: "quantity", in: "both", value: (row) => row.quantity },
    { header: "unit_amount_cents", in: "both", value: (row) => row.unitAmountCents },
    { header: "package_id", in: "shop", value: (row) => row.packageId },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ orderLineRows }) => orderLineRows,
    note: EXPORT_FILE_NOTES["order_line_items.csv"],
  },
  diver: {
    rows: ({ orderLineRows }) => orderLineRows,
    note: "The lines on each of this diver's orders.",
  },
});

export const TIPS_CSV = sharedFile<ShopRow<"tipRows">>({
  file: "tips.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    {
      header: "person_id",
      in: "shop",
      value: (row, { bookingPerson }) => bookingPerson.get(row.bookingId) ?? null,
    },
    {
      header: "person_name",
      in: "shop",
      value: (row, { bookingPerson, personName }) =>
        nameOf(personName, bookingPerson.get(row.bookingId)),
    },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "currency", in: "both", value: (row) => row.currency },
    { header: "amount_cents", in: "both", value: (row) => row.amountCents },
    { header: "stripe_session_id", in: "shop", value: (row) => row.stripeSessionId },
    { header: "expires_at", in: "shop", value: (row) => row.expiresAt },
    { header: "completed_at", in: "both", value: (row) => row.completedAt },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: { rows: ({ tipRows }) => tipRows, note: EXPORT_FILE_NOTES["tips.csv"] },
  diver: {
    rows: ({ tipRows }) => tipRows,
    note: "Crew tips this diver started from their own post-trip recap page.",
  },
});

export const DIVE_PACKAGE_ENTITLEMENTS_CSV = sharedFile<ShopRow<"entitlementRows">>({
  file: "dive_package_entitlements.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    {
      header: "package_name",
      in: "diver",
      value: (row, { packageName }) => packageName.get(row.packageId),
    },
    { header: "package_id", in: "shop", value: (row) => row.packageId },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    { header: "order_id", in: "shop", value: (row) => row.orderId },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "consumed_at", in: "both", value: (row) => row.consumedAt },
    { header: "expires_at", in: "both", value: (row) => row.expiresAt },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ entitlementRows }) => entitlementRows,
    note: EXPORT_FILE_NOTES["dive_package_entitlements.csv"],
  },
  diver: {
    rows: ({ entitlementRows }) => entitlementRows,
    note: "Prepaid dives this diver bought — spent and still owed.",
  },
});

/** Which outline sessions of a course each student has been ticked through, and by whom. */
export const COURSE_SESSION_PROGRESS_CSV = sharedFile<ShopRow<"courseSessionProgressRows">>({
  file: "course_session_progress.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "both", value: (row) => row.personId },
    { header: "course_id", in: "both", value: (row) => row.courseId },
    { header: "step_title", in: "both", value: (row) => row.stepTitle },
    { header: "done_at", in: "both", value: (row) => row.doneAt },
    { header: "done_by_person_id", in: "shop", value: (row) => row.doneByPersonId },
  ],
  shop: {
    rows: (context) => context.courseSessionProgressRows,
    note: EXPORT_FILE_NOTES["course_session_progress.csv"],
  },
  diver: {
    rows: (context) => context.courseSessionProgressRows,
    note: EXPORT_FILE_NOTES["course_session_progress.csv"],
  },
});

/** Inert personal computer evidence, including records marked deleted. */
export const COMPUTER_IMPORT_BATCHES_CSV = sharedFile<ShopRow<"computerImportBatchesRows">>({
  file: "computer_import_batches.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "both", value: (row) => row.personId },
    { header: "request_key", in: "both", value: (row) => row.requestKey },
    { header: "selection_hash", in: "both", value: (row) => row.selectionHash },
    { header: "imported_count", in: "both", value: (row) => row.importedCount },
    { header: "skipped_count", in: "both", value: (row) => row.skippedCount },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: {
    rows: (context) => context.computerImportBatchesRows,
    note: EXPORT_FILE_NOTES["computer_import_batches.csv"],
  },
  diver: {
    rows: (context) => context.computerImportBatchesRows,
    note: EXPORT_FILE_NOTES["computer_import_batches.csv"],
  },
});

/** Inert personal computer evidence, including records marked deleted. */
export const COMPUTER_DIVES_CSV = sharedFile<ShopRow<"computerDivesRows">>({
  file: "computer_dives.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "both", value: (row) => row.personId },
    { header: "batch_id", in: "both", value: (row) => row.batchId },
    { header: "fingerprint", in: "both", value: (row) => row.fingerprint },
    { header: "record", in: "both", value: (row) => JSON.stringify(row.record) },
    { header: "annotation", in: "both", value: (row) => row.annotation },
    { header: "deleted_at", in: "both", value: (row) => row.deletedAt },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: {
    rows: (context) => context.computerDivesRows,
    note: EXPORT_FILE_NOTES["computer_dives.csv"],
  },
  diver: {
    rows: (context) => context.computerDivesRows,
    note: EXPORT_FILE_NOTES["computer_dives.csv"],
  },
});

/** Inert personal computer evidence, including records marked deleted. */
export const COMPUTER_DIVE_PROFILES_CSV = sharedFile<ShopRow<"computerDiveProfilesRows">>({
  file: "computer_dive_profiles.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "both", value: (row) => row.personId },
    { header: "dive_id", in: "both", value: (row) => row.diveId },
    { header: "samples", in: "both", value: (row) => JSON.stringify(row.samples) },
  ],
  shop: {
    rows: (context) => context.computerDiveProfilesRows,
    note: EXPORT_FILE_NOTES["computer_dive_profiles.csv"],
  },
  diver: {
    rows: (context) => context.computerDiveProfilesRows,
    note: EXPORT_FILE_NOTES["computer_dive_profiles.csv"],
  },
});

export const TRIP_CREDIT_CSV = sharedFile<ShopRow<"tripCreditRows">>({
  file: "trip_credit_entries.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    { header: "kind", in: "both", value: (row) => row.kind },
    { header: "amount_cents", in: "both", value: (row) => row.amountCents },
    { header: "currency", in: "both", value: (row) => row.currency },
    { header: "reason", in: "both", value: (row) => row.reason },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "restores_entry_id", in: "both", value: (row) => row.restoresEntryId },
    { header: "actor_person_id", in: "shop", value: (row) => row.actorPersonId },
    { header: "occurred_at", in: "both", value: (row) => row.occurredAt },
  ],
  shop: {
    rows: ({ tripCreditRows }) => tripCreditRows,
    note: EXPORT_FILE_NOTES["trip_credit_entries.csv"],
  },
  diver: {
    rows: ({ tripCreditRows }) => tripCreditRows,
    note: EXPORT_FILE_NOTES["trip_credit_entries.csv"],
  },
});
