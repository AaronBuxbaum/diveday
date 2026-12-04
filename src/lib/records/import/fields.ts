import type { CertificationAgency } from "@/db/schema";
import { CERTIFICATION_AGENCIES } from "@/lib/certifications/certification-options";
import { normalizeImportKey } from "@/lib/records/import-key";

/**
 * Sized for the largest file the switching guides actually ask an owner to
 * export. That used to be a contact list — a few thousand divers, one row each.
 * With prior visits (ADR 20260725-import-prior-visits) it is a **bookings**
 * export: one row per booking per diver, so a ten-year-old shop's file is an
 * order of magnitude larger than its roster. The old 2 MB / 5,000-row ceiling
 * rejected exactly the file the new columns exist to read.
 *
 * Still well under the 16 MB Server Actions body limit set in `next.config.ts`
 * (ADR 20260723-upload-transport-limit), which remains the real transport
 * ceiling — these are the app's own bounds, and they stay explicit rather than
 * inheriting whatever the framework happens to allow.
 */
export const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 20_000;
/** A bookings export is column-heavy (per-item, per-fee, per-tax breakdowns). */
export const MAX_IMPORT_COLUMNS = 64;
export const MAX_IMPORT_CELL_LENGTH = 2_000;

/**
 * Certification agencies we can name; anything else lands as "other".
 *
 * *Is* the pg enum rather than a copy that mirrors it, so an agency added to
 * the database is one an import can immediately recognize — a hand-kept second
 * list is how a shop's honest CMAS card would have kept landing as "other"
 * after the column started accepting it (DOM-L1).
 *
 * Widening this list has **two** ways to go wrong, and only one of them is
 * about cells that already resolved:
 *
 *   - A cell that resolved to agency A must not start resolving to agency B.
 *     Order is what rules that out: `normalizeAgency` takes the first entry the
 *     cell names, the order here is the enum's declaration order, and every
 *     agency added has been appended after the ones already recognized.
 *   - A cell that resolved to **nothing** must not start resolving to an
 *     agency. That is the failure the order argument says nothing about, and it
 *     is the worse one: `other` comes with an `agency_unrecognized` issue, so
 *     the shop is *told*; a wrong agency is silent, and the staffer who cannot
 *     find the card in that agency's portal either refuses a certified diver at
 *     the rail or stops looking cards up at all. `normalizeAgency` matches whole
 *     tokens for exactly this reason — see its own note.
 */
// `CERTIFICATION_AGENCIES` rather than `certificationAgency.enumValues`: this
// module is imported by `ImportWizard.tsx`, which is `"use client"`, and the
// value import of the schema put drizzle-orm and every table definition in that
// route's browser bundle (133,786 bytes raw / 26.1 KB gzip). The schema builds
// its pgEnum from this same array, so the two cannot drift.
export const IMPORT_AGENCIES = CERTIFICATION_AGENCIES;
export type ImportAgency = CertificationAgency;

/** Recreational ladder rungs; mirrors the certification_level pg enum. */
export const IMPORT_LEVELS = [
  "open_water",
  "advanced_open_water",
  "rescue",
  "divemaster",
  "instructor",
] as const;
export type ImportLevel = (typeof IMPORT_LEVELS)[number];

/** Canonical fields the importer understands. Everything else is left in the file, noted. */
export const IMPORT_FIELDS = [
  "first_name",
  "last_name",
  "full_name",
  "email",
  "phone",
  "date_of_birth",
  "emergency_contact_name",
  "emergency_contact_phone",
  "dive_insurance",
  "certification_agency",
  "certification_level",
  "certification_number",
  "certification_status",
  "specialty",
  "specialty_certification_number",
  "nitrox_certified",
  "nitrox_certification_number",
  "bcd_size",
  "wetsuit_size",
  "boot_size",
  "fin_size",
  "waiver_accepted",
  "waiver_signed_at",
  "waiver_source_name",
  "waiver_document_url",
  "medical_document_url",
  // Financial history comes before the generic prior-visit columns. Mapping is
  // first-match-wins, so a specific transaction/receipt export gets to claim
  // its own columns before a booking-history fallback sees them. We
  // intentionally do not map card number, CVC, PAN, or payment-method columns.
  "payment_date",
  "payment_status",
  "payment_amount",
  "payment_currency",
  "payment_direction",
  "payment_reference",
  "receipt_reference",
  "receipt_document_url",
  "stripe_reference",
  // Prior-visit columns, last on purpose: their aliases are the most generic in
  // the file ("date", "amount", "description"), and field claiming is
  // first-match-wins in this order, so every specific field gets its pick first.
  "visit_date",
  "visit_title",
  "visit_status",
  "visit_amount",
  "visit_reference",
  "internal_notes",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/**
 * Header aliases the rivals actually emit (DiveShop360 customer/cert exports,
 * DiveAdmin CSVs, Smartwaiver participant CSVs) plus a generic spreadsheet and
 * our own contacts.csv. Headers are normalized (lower-cased, punctuation and
 * whitespace collapsed to single underscores) before lookup, so "First Name",
 * "first-name", and "FIRST_NAME" all resolve here.
 */
export const HEADER_ALIASES: Record<ImportField, string[]> = {
  first_name: ["first_name", "first", "firstname", "given_name", "given"],
  last_name: ["last_name", "last", "lastname", "surname", "family_name"],
  full_name: [
    "full_name",
    "name",
    "diver_name",
    "customer_name",
    "member_name",
    "contact_name",
    "participant_name",
    // A booking tool's manifest download names its people as guests or
    // passengers ("Try it Saturday": a trip's list pasted onto one departure).
    "guest_name",
    "passenger_name",
  ],
  email: ["email", "email_address", "e_mail", "mail"],
  phone: ["phone", "phone_number", "mobile", "mobile_phone", "cell", "telephone", "phone_1"],
  date_of_birth: ["date_of_birth", "dob", "birth_date", "birthdate", "born", "date_of_birth_dob"],
  emergency_contact_name: [
    "emergency_contact_name",
    "emergency_contact",
    "emergency_name",
    "ice_name",
    "next_of_kin",
  ],
  emergency_contact_phone: [
    "emergency_contact_phone",
    "emergency_phone",
    "ice_phone",
    "next_of_kin_phone",
  ],
  // Free text as the diver carries it ("DAN #12345"). Never a gate — a safety
  // detail the crew wants on hand in an incident (docs/product/glossary.md).
  dive_insurance: [
    "dive_insurance",
    "insurance",
    "dive_accident_insurance",
    "insurance_provider",
    "dan",
    "dan_number",
    "dan_membership",
    "dan_member_number",
  ],
  certification_agency: ["certification_agency", "cert_agency", "agency", "certifying_agency"],
  certification_level: [
    "certification_level",
    "cert_level",
    "level",
    "certification",
    "cert",
    "highest_certification",
    "highest_cert",
    "certification_type",
    "rating",
  ],
  certification_number: [
    "certification_number",
    "cert_number",
    "certification_no",
    "cert_no",
    "diver_number",
    "c_card_number",
    "certification_id",
    "certification_identifier",
    "certification_card_number",
  ],
  certification_status: [
    "certification_status",
    "cert_status",
    "verified",
    "verification_status",
    "status",
  ],
  specialty: [
    "specialty",
    "specialties",
    "specialty_card",
    "specialty_cards",
    "specialty_certification",
    "specialty_certifications",
    "specialty_level",
    "specialty_type",
  ],
  specialty_certification_number: [
    "specialty_certification_number",
    "specialty_number",
    "specialty_cert_number",
    "specialty_card_number",
    "specialty_certification_no",
  ],
  nitrox_certified: ["nitrox_certified", "nitrox", "enriched_air", "eanx", "nitrox_certification"],
  nitrox_certification_number: [
    "nitrox_certification_number",
    "nitrox_number",
    "nitrox_cert_number",
    "eanx_number",
    "nitrox_card_number",
  ],
  bcd_size: ["bcd_size", "bcd"],
  wetsuit_size: ["wetsuit_size", "wetsuit", "suit_size", "exposure_suit"],
  boot_size: ["boot_size", "boot", "boots"],
  fin_size: ["fin_size", "fin", "fins"],
  waiver_accepted: [
    "waiver_accepted",
    "waiver_signed",
    "waiver_on_file",
    "liability_release_signed",
    "release_signed",
    "signed_waiver",
    "waiver_complete",
  ],
  waiver_signed_at: [
    "waiver_signed_at",
    "waiver_date",
    "release_signed_at",
    "waiver_signature_date",
    "signed_date",
    "date_signed",
  ],
  waiver_source_name: [
    "waiver_source_name",
    "waiver_source",
    "prior_shop",
    "previous_shop",
    "source_shop",
    "imported_from",
  ],
  waiver_document_url: [
    "waiver_document_url",
    "waiver_scan_url",
    "waiver_file_url",
    "waiver_pdf_url",
    "signed_waiver_url",
  ],
  medical_document_url: [
    "medical_document_url",
    "medical_history_url",
    "medical_scan_url",
    "medical_form_url",
  ],
  payment_date: [
    "payment_date",
    "paid_at",
    "paid_date",
    "transaction_date",
    "charge_date",
    "refund_date",
    "receipt_date",
  ],
  payment_status: [
    "payment_status",
    "transaction_status",
    "charge_status",
    "refund_status",
    "payment_state",
  ],
  payment_amount: [
    "payment_amount",
    "amount_paid",
    "total_paid",
    "paid_amount",
    "refund_amount",
    "refunded_amount",
    "transaction_amount",
    "charge_amount",
  ],
  payment_currency: ["payment_currency", "transaction_currency", "currency_code", "currency"],
  payment_direction: ["payment_direction", "transaction_type", "transaction_direction"],
  payment_reference: [
    "payment_reference",
    "payment_id",
    "transaction_id",
    "transaction_reference",
    "charge_reference",
  ],
  receipt_reference: ["receipt_reference", "receipt_id", "receipt_number", "receipt_no"],
  receipt_document_url: [
    "receipt_document_url",
    "receipt_url",
    "receipt_pdf_url",
    "receipt_file_url",
    "invoice_pdf_url",
  ],
  stripe_reference: [
    "stripe_reference",
    "stripe_invoice_id",
    "stripe_payment_intent_id",
    "stripe_charge_id",
  ],
  // The bookings/orders exports the switching guides walk an owner through:
  // FareHarbor's Bookings and Contacts reports, Rezdy's Sales/Orders report and
  // Data export, EVE and DiveShop360 sales history, and a shop's own spreadsheet.
  visit_date: [
    "visit_date",
    "trip_date",
    "booking_date",
    "tour_date",
    "activity_date",
    "departure_date",
    "dive_date",
    "date_of_visit",
    "order_date",
    "purchase_date",
    "sale_date",
    "start_date",
    "date",
  ],
  visit_title: [
    "visit_title",
    "trip_name",
    "tour_name",
    "activity_name",
    "product_name",
    "item_name",
    "booking_item",
    "experience",
    "trip",
    "tour",
    "activity",
    "product",
    "item",
    "description",
  ],
  visit_status: [
    "visit_status",
    "booking_status",
    "order_status",
    "reservation_status",
    "trip_status",
    "attendance",
    "attendance_status",
  ],
  visit_amount: [
    "visit_amount",
    "amount",
    "total",
    "total_amount",
    "order_total",
    "booking_total",
    "grand_total",
    "price_paid",
    "paid",
  ],
  visit_reference: [
    "visit_reference",
    "booking_id",
    "booking_reference",
    "booking_number",
    "booking_no",
    "order_id",
    "order_number",
    "order_no",
    "reservation_id",
    "confirmation_number",
    "confirmation_code",
    "reference",
  ],
  internal_notes: [
    "internal_notes",
    "internal_note",
    "notes",
    "note",
    "staff_notes",
    "staff_note",
    "customer_notes",
    "customer_note",
    "admin_notes",
    "admin_note",
    "diver_notes",
    "diver_note",
    "comments",
    "comment",
    "remarks",
    "remark",
    "general_notes",
    "memo",
    "memos",
  ],
};

/**
 * The field a header names by alias, or null: the column mapping a pasted
 * trip list reads its name, email and phone columns with (`src/features/bookings/paste-list/read.ts`),
 * so the two readers never disagree about what "Mobile" or "Customer Name" is.
 */
export function importFieldForHeader(header: string): ImportField | null {
  const key = normalizeImportKey(header);
  return IMPORT_FIELDS.find((field) => HEADER_ALIASES[field].includes(key)) ?? null;
}

/**
 * Columns whose presence means "there is medical/liability content here we are
 * deliberately not importing". Matched loosely so a shop is told, once, that
 * their health data stays behind rather than silently dropped.
 */
export const MEDICAL_HEADER_PATTERN =
  /medical|health|rstc|allerg|physician|doctor|condition|diagnos|medication|liability|indemnif/i;

/**
 * A source may call a certification identifier a "card number", but that
 * exact generic header is indistinguishable from a PAN. Refuse the ambiguous
 * aliases at the mapping boundary instead of relying on every future alias
 * list to remember the payment-data rule. Explicit certification-prefixed
 * headers (and known `c_card_number`) remain safe certification evidence.
 */
export const SENSITIVE_PAYMENT_HEADER_PATTERN =
  /^(?:card_number|card_no|pan|primary_account_number|cvc|cvv|security_code|payment_method(?:_id)?|(?:stripe_)?payment_method_id|payment_token|card_token|card_on_file_token)$/;

// `amount_cents` is a PostgreSQL `integer`. Parsing a value that JavaScript
// can represent but Postgres cannot would turn one hostile source cell into a
// failed import transaction, so leave that amount visible-but-unaggregated.
export const POSTGRES_INTEGER_MAX = 2_147_483_647;

/**
 * Row identity for the published scope table below — the stable code each
 * rendering surface maps to its own bundle's words (codes-not-sentences, ADR
 * 20260731-domain-layer-copy-leaks). The diver-facing map is
 * `IMPORT_SCOPE_ROW_KEYS` in src/lib/public-site/migration-guides.ts; the staff importer
 * keeps its own staff-bundle map.
 */
export type ImportScopeRowId =
  | "contact"
  | "emergencyContact"
  | "diveInsurance"
  | "rentalSizes"
  | "certificationCard"
  | "specialtyCards"
  | "nitrox"
  | "signedWaivers"
  | "waiverDocuments"
  | "role"
  | "cardOnFile"
  | "pastVisits"
  | "paymentHistory"
  | "serviceHistory"
  | "diverNotes";

/**
 * Published scope table — what the importer takes. The words live in the
 * message bundles (`marketing.guides.shared.scopeTable.*` for the switching
 * pages, `settings.import.scopeTable.*` for the staff importer); this holds
 * the rows, their order, and the honest bucket each one lands in, so every
 * surface renders the same table from this one source.
 *
 * Two honest buckets, no alarm-red middle ground: `included` is what comes
 * across, `stays-behind` is what a contact file simply doesn't carry (and where
 * it lives instead). Cards come across as **verified and flagged imported** —
 * DiveDay assumes a record already in your system was checked there, so it
 * trusts it and offers a one-tap staff confirm rather than re-capturing it as an
 * unverified claim (ADR 20260724-import-verified-cards). Expiry, fill-time
 * re-checks, and the never-reconstruct-medical-answers rule all still hold.
 */
export const IMPORT_HONESTY_TABLE: {
  id: ImportScopeRowId;
  scope: "included" | "stays-behind";
}[] = [
  { id: "contact", scope: "included" },
  { id: "emergencyContact", scope: "included" },
  { id: "diveInsurance", scope: "included" },
  { id: "rentalSizes", scope: "included" },
  { id: "certificationCard", scope: "included" },
  { id: "specialtyCards", scope: "included" },
  { id: "nitrox", scope: "included" },
  { id: "signedWaivers", scope: "included" },
  { id: "waiverDocuments", scope: "included" },
  { id: "role", scope: "included" },
  { id: "cardOnFile", scope: "stays-behind" },
  { id: "pastVisits", scope: "included" },
  { id: "paymentHistory", scope: "included" },
  { id: "serviceHistory", scope: "included" },
  { id: "diverNotes", scope: "included" },
];
