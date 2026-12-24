import type { DiveSpecialty } from "@/db/schema";
import type { SizedRentalKind } from "@/lib/gear/rentals";
import type { Email } from "@/lib/people/email";
import type { CalendarDate } from "@/lib/time/calendar-date";
import type { ImportAgency, ImportField, ImportLevel } from "./fields";

/** One row's cells, read by the field its column maps to. */
export type RowCells = (field: ImportField) => string | undefined;

/**
 * Every distinct shape an import-row issue can take. `src/app` looks each
 * code up in the staff bundle (`settings.import.issues.*`) and interpolates
 * `ImportIssue.params` — this file never renders English, only says which
 * situation happened and with what values (same pattern as
 * `ReadinessBlockerCode` in `src/lib/boarding/readiness/`).
 */
export type ImportIssueCode =
  | "manual_identity_conflict"
  | "email_invalid"
  | "card_marked_unverified"
  | "specialty_not_gated"
  | "specialty_no_card_number"
  | "specialty_imported_verified"
  | "specialty_imported_pending"
  | "agency_unrecognized"
  | "level_names_specialty"
  | "level_is_technical"
  | "level_not_gated"
  | "level_no_card_number"
  | "cert_imported_verified"
  | "cert_imported_pending"
  | "nitrox_imported_verified"
  | "nitrox_imported_pending"
  | "nitrox_no_card_number"
  | "waiver_date_invalid"
  | "waiver_date_future"
  | "waiver_imported"
  | "dob_invalid"
  | "visit_date_unreadable"
  | "visit_no_reference"
  | "visit_no_date"
  | "payment_history_date_unreadable"
  | "payment_history_no_date"
  | "no_name"
  | "merged_duplicate"
  | "no_email_new_record"
  | "size_too_long";

/**
 * The data a translated message needs to fill in its placeholders. Which
 * fields are set depends on `code` — a flat bag (the same shape as
 * `ReadinessBlockerParams`) rather than a one-off type per code, since a
 * field name (`value`, `level`, `specialty`) is reused across the codes that
 * need it.
 */
type ImportIssueParams = {
  email?: string;
  value?: string;
  /**
   * Which column the issue is about, as the same `ImportField` code the
   * wizard's own mapping table is keyed by — a code, never a word, like
   * everything else this file emits. The preview resolves it to the column
   * label a staffer already sees on that header (`ImportWizard.tsx`), so a row
   * with three unusable size cells says which piece to re-enter instead of
   * repeating one sentence three times.
   */
  field?: ImportField;
  parsed?: string;
  status?: string;
  specialty?: string;
  level?: string;
  count?: number;
  row?: number;
};

export type ImportIssue = {
  level: "error" | "warning" | "info";
  code: ImportIssueCode;
  params?: ImportIssueParams;
};

/**
 * A migrated card. `sourceLabel` is the optional prior-shop/system name the row
 * carried (the `waiver_source_name`/`prior_shop` column) — a card imports as
 * `verified` because the prior system already checked it, flagged with this
 * provenance and surfaced for a one-tap staff confirm (ADR
 * 20260724-import-verified-cards).
 */
/**
 * `verified` is the normal import posture — the shop's own system checked this
 * card (ADR 20260724-import-verified-cards). `pending` is the fail-closed
 * fallback for a row that undercuts that premise: the source's own status column
 * says the card was never verified. Those cards import as staff-review claims
 * instead.
 */
export type PreparedCardStatus = "verified" | "pending";

export type PreparedCert = {
  agency: ImportAgency;
  level: ImportLevel;
  identifier: string;
  sourceLabel: string | null;
  status: PreparedCardStatus;
};

/**
 * A migrated specialty card (ADR 20260725-import-specialty-cards). Lands
 * `verified` and flagged imported like a level card, but its *gate* stays shut
 * until a staffer confirms it — see `specialtyBlocker` in src/lib/boarding/readiness/.
 */
export type PreparedSpecialty = {
  agency: ImportAgency;
  specialty: DiveSpecialty;
  identifier: string;
  sourceLabel: string | null;
  status: PreparedCardStatus;
};
export type PreparedNitrox = {
  agency: ImportAgency;
  identifier: string;
  sourceLabel: string | null;
  status: PreparedCardStatus;
};

/**
 * A trusted claim that the diver already accepted a waiver (and its medical
 * clearance) at a prior shop (ADR 20260724-import-waiver-acceptance).
 * `signedAt` is a validated calendar date when the row gives one; otherwise
 * the commit stamps the import time instead of guessing one. The document
 * URLs are raw, staff-pasted text at this stage — `src/features/records/import/store.ts` fetches
 * and re-stores them (or drops them) before anything is written.
 */
export type PreparedWaiver = {
  signedAt: string | null;
  sourceLabel: string | null;
  documentUrl: string | null;
  medicalDocumentUrl: string | null;
};

/**
 * One visit the diver made at the prior shop (ADR 20260725-import-prior-visits).
 * Everything here is carried across as the file wrote it — this is a record of
 * what another system said, not a claim DiveDay is making.
 *
 * `visitedOn` is the only required part: a visit with no date can't be placed on
 * a timeline, and a history you can't order is not history. `statusLabel` and
 * `amountLabel` are verbatim text on purpose (see `prior_visits` in
 * src/db/schema.ts) — a booking is not a dive, and the money is display-only.
 */
export type PreparedVisit = {
  /** Validated calendar date, shop-local. */
  visitedOn: CalendarDate;
  title: string | null;
  /** The source's own status word, un-mapped ("Completed", "Cancelled"). */
  statusLabel: string | null;
  /** Raw money text, never parsed to a number. */
  amountLabel: string | null;
  sourceLabel: string | null;
  sourceReference: string | null;
  /** What a re-import keys on so the same file twice is not two histories. */
  dedupeKey: string;
};

/**
 * A source-system payment, refund, or receipt. Unlike `PreparedVisit`, this
 * can reach the financial aggregate when (and only when) its amount can be
 * read with a supported currency and its source wording gives it a direction.
 * It still remains an unverified source row, never a local order or Stripe
 * payment.
 */
export type PreparedImportedPaymentHistory = {
  /** Validated calendar date, shop-local. */
  occurredOn: CalendarDate;
  /** A conservative source-derived direction, not a DiveDay payment status. */
  direction: "payment" | "refund" | "unknown";
  title: string | null;
  statusLabel: string | null;
  /** Raw money text; may be null for a receipt-only row. */
  amountLabel: string | null;
  /** Raw source currency text, if a dedicated column carried it. */
  currencyLabel: string | null;
  paymentReference: string | null;
  receiptReference: string | null;
  /** Raw URL until the server-side commit re-stores it or drops it. */
  receiptDocumentUrl: string | null;
  sourceLabel: string | null;
  sourceReference: string | null;
  /** A source-exported Stripe object id; never treated as verified on import. */
  stripeReference: string | null;
  dedupeKey: string;
};

/**
 * A booking the old system sold for a day after the shop's today. It is not a
 * visit (nobody has dived it), and it is not a seat here either: the preview
 * lists it so the shop adds it on the board or keeps it where it was sold
 * until it sails. Nothing is written for it.
 */
export type PreparedBookingAfterToday = {
  bookedFor: CalendarDate;
  title: string | null;
  sourceReference: string | null;
};

export type PreparedRow = {
  /** 1-based row number in the file body (header is not counted). */
  rowNumber: number;
  fullName: string;
  email: Email | null;
  phone: string | null;
  /** Only ever a real, plausible calendar date — an unusable one is dropped with a warning. */
  dateOfBirth: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  /** Free text as the diver carries it ("DAN 12345"); never a gate. */
  diveInsurance: string | null;
  cert: PreparedCert | null;
  /**
   * Every specialty this row names — a "Specialties" cell holding "Deep, Wreck"
   * is two cards, not a conflict, because the row's one agency number is the
   * diver's number and the table is keyed on the specialty too
   * (ADR 20260725-import-specialty-cards).
   */
  specialties: PreparedSpecialty[];
  nitrox: PreparedNitrox | null;
  sizes: {
    bcdSize: string | null;
    wetsuitSize: string | null;
    bootSize: string | null;
    finSize: string | null;
  };
  /**
   * Sizes the file carried that no size box could hold, kept so the value
   * survives the confirm.
   *
   * Declining rather than truncating is right — a cut-off size is a plausible
   * wrong size that reaches the packing list verbatim — but the argument for it
   * rested on "the full cell is on the report", and the report is transient: a
   * shop importing four hundred rows will not catch twelve warnings in the
   * preview, and once they tap through DiveDay held nothing at all. `commitContactImport` files
   * each of these as a staff note.
   *
   * Bounded by {@link echoedCell} like the warning beside it. Any real size is
   * under that bound and survives whole; what it stops is a 2,000-character
   * cell becoming a line on the boat manifest, which is where a staff note is
   * read.
   */
  declinedSizes: { kind: SizedRentalKind; value: string }[];
  waiver: PreparedWaiver | null;
  /**
   * The visit this row records at the prior shop, when it carried a readable
   * date. A bookings export is one row per booking, so this is the field that
   * makes a `merge` row worth writing even when it holds no new card
   * (ADR 20260725-import-prior-visits).
   */
  visit: PreparedVisit | null;
  /** A booking dated after the shop's today, which is listed and never filed as a visit. */
  bookingAfterToday: PreparedBookingAfterToday | null;
  /** Unverified source payment/refund/receipt history, separate from live orders. */
  paymentHistory: PreparedImportedPaymentHistory | null;
  /** Internal / staff / diver notes imported into the diver's record. */
  notes: string | null;
  /**
   * `import` writes the person and everything on the row. `merge` is a row whose
   * email already appeared earlier in the same file: it is the *same diver*, so
   * its cards, waiver, and sizes are written onto that diver and its contact
   * fields are left alone (the first row wins). That is the shape of a
   * certification export — one row per card, so a three-card diver appears three
   * times — and treating those rows as duplicate *people* silently discarded
   * every card after the first (`dive-domain-expert` review). `skip` never
   * touches the database.
   */
  action: "import" | "merge" | "skip";
  /** For a `merge` row, the earlier row number this diver came in on. */
  mergedIntoRow: number | null;
  issues: ImportIssue[];
};

export type ColumnMapping = {
  field: ImportField;
  header: string;
  columnIndex: number;
  /** Matched by a Claude assist rather than an alias (`ImportAssist`). */
  assisted?: true;
  /** Explicitly matched by staff; the whole file loses trusted evidence authority. */
  manual?: true;
};

/**
 * Every reason a file can't be prepared at all, before any row is read — the
 * same code/params pattern as `ImportIssueCode`, so a caller resolves it
 * through the staff bundle rather than this file ever building a sentence.
 */
export type ImportFatalCode =
  | "file_too_large"
  | "file_empty"
  | "too_many_columns"
  | "too_many_rows"
  | "cell_too_long_header"
  | "cell_too_long_row"
  | "no_name_column";

export type ImportFatalParams = {
  limitMb?: string;
  count?: number;
  limit?: number;
  row?: number;
};

type ImportFatal = { code: ImportFatalCode; params?: ImportFatalParams };

export type PreparedImport = {
  mapping: ColumnMapping[];
  unmappedColumns: string[];
  ignoredMedicalColumns: string[];
  rows: PreparedRow[];
  totals: {
    total: number;
    /** Rows that bring in a diver. */
    importable: number;
    /** Rows that add evidence to a diver an earlier row already brought in. */
    merged: number;
    skipped: number;
    withCard: number;
    /** Specialty *cards*, not rows — one row can name several. */
    withSpecialty: number;
    withNitrox: number;
    withWaiver: number;
    /** Prior visits this file records, across importable and merge rows. */
    withVisit: number;
    /** Bookings dated after the shop's today, across importable and merge rows. */
    bookingsAfterToday: number;
    /** Unverified payment/refund/receipt source rows this file records. */
    withPaymentHistory: number;
    withNotes: number;
  };
  /** Set when the file has no header row, or no recognizable identity column. */
  fatal: ImportFatal | null;
};
