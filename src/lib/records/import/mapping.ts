import { normalizeImportKey } from "@/lib/records/import-key";
import { isTechnicalCertName } from "./cards";
import {
  HEADER_ALIASES,
  IMPORT_FIELDS,
  IMPORT_LEVELS,
  type ImportField,
  type ImportLevel,
  MEDICAL_HEADER_PATTERN,
  SENSITIVE_PAYMENT_HEADER_PATTERN,
} from "./fields";
import type { ColumnMapping } from "./types";

/**
 * Turn raw CSV text into a validated, safety-normalized import plan. Pure: no
 * database, no clock, no framework — the browser preview and the server commit
 * both call this and must agree.
 */
/**
 * **What a Claude assist added to the header aliases** (ADR
 * 20261018-claude-assists; the `import` assist, `src/lib/ai/assists/import-mapping.ts`):
 * a field for a header the aliases did not know, and a ladder rung for a level
 * spelling `normalizeLevel` did not read. It only ever fills a gap: an alias
 * match wins, a medical or payment-method header is never mapped, and a field
 * outside {@link ASSIST_MAPPABLE_FIELDS} is ignored.
 *
 * **A card it touched is never verified.** An imported card lands verified on
 * the premise that the shop's old system checked it (ADR
 * 20260724-import-verified-cards); a column Claude matched is not that system's
 * word, so every card in a file with an assisted card column, and every rung
 * read through an assisted spelling, imports `pending` for a staffer to
 * confirm. The assist clears no gate.
 */
export type ImportAssist = {
  readonly headers: Readonly<Record<string, ImportField>>;
  readonly levels: Readonly<Record<string, ImportLevel>>;
};

/**
 * Fields an assist may never fill: each is a gate's evidence, a medical pointer,
 * or who the row is. A name or an email decides which diver a row's verified
 * card and trusted waiver land on (the commit merges by email), and a date of
 * birth is the age gate's evidence, so only the shop's own header may name
 * them. An assisted emergency contact only fills a blank (`commitContactImport`).
 */
const ASSIST_UNMAPPABLE_FIELDS: ReadonlySet<ImportField> = new Set<ImportField>([
  "full_name",
  "first_name",
  "last_name",
  "email",
  "date_of_birth",
  "certification_status",
  "nitrox_certified",
  "waiver_accepted",
  "waiver_signed_at",
  "waiver_document_url",
  "medical_document_url",
]);

export const ASSIST_MAPPABLE_FIELDS: readonly ImportField[] = IMPORT_FIELDS.filter(
  (field) => !ASSIST_UNMAPPABLE_FIELDS.has(field),
);

/** Explicit staff mapping may identify customers, but cannot supply gate evidence. */
export const MANUAL_MAPPABLE_FIELDS: readonly ImportField[] = [
  "full_name",
  "first_name",
  "last_name",
  "email",
  ...ASSIST_MAPPABLE_FIELDS,
];
export type ManualImportMapping = Readonly<Record<string, ImportField>>;

/** The fields that make a card; a file whose card column came from an assist imports pending. */
const CARD_FIELDS: ReadonlySet<ImportField> = new Set<ImportField>([
  "certification_agency",
  "certification_level",
  "certification_number",
  "specialty",
  "specialty_certification_number",
  "nitrox_certification_number",
]);

/** The level-spelling key an assist's `levels` map is read by. */
export function assistLevelKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * The headers this file has that no alias claims, minus the ones that are
 * never mapped (medical, payment method). What an assist is asked about.
 */
export function unclaimedImportHeaders(headers: readonly string[]): string[] {
  const claimed = new Set<ImportField>();
  const out: string[] = [];
  for (const raw of headers) {
    const header = raw.trim();
    const normalized = normalizeImportKey(header);
    if (!normalized) continue;
    if (SENSITIVE_PAYMENT_HEADER_PATTERN.test(normalized) || MEDICAL_HEADER_PATTERN.test(header)) {
      continue;
    }
    const field = IMPORT_FIELDS.find(
      (candidate) => !claimed.has(candidate) && HEADER_ALIASES[candidate].includes(normalized),
    );
    if (field) claimed.add(field);
    else out.push(header);
  }
  return out;
}

/** The field an assist gave a header, when it may fill it and no column already has. */
function assistedField(
  assist: ImportAssist | undefined,
  header: string,
  claimed: ReadonlySet<ImportField>,
): ImportField | null {
  const field = assist && Object.hasOwn(assist.headers, header) ? assist.headers[header] : null;
  return field && ASSIST_MAPPABLE_FIELDS.includes(field) && !claimed.has(field) ? field : null;
}

/** The rung an assist gave a level spelling `normalizeLevel` could not read; never a technical name. */
export function assistedLevel(
  assist: ImportAssist | undefined,
  raw: string | undefined,
): ImportLevel | null {
  if (!assist || !raw || isTechnicalCertName(raw)) return null;
  const level = assist.levels[assistLevelKey(raw)];
  return level && IMPORT_LEVELS.includes(level) ? level : null;
}

/**
 * Which column is which field: an alias first, then (only for a gap) a Claude
 * assist's suggestion. A payment-method header is left unmapped and a medical
 * one ignored before any assist is consulted.
 */
export function mapImportHeaders(
  headers: readonly string[],
  assist: ImportAssist | undefined,
  manual: ManualImportMapping | undefined,
) {
  const mapping: ColumnMapping[] = [];
  const unmappedColumns: string[] = [];
  const ignoredMedicalColumns: string[] = [];
  const claimedFields = new Set<ImportField>();

  headers.forEach((rawHeader, columnIndex) => {
    const header = rawHeader.trim();
    const normalized = normalizeImportKey(header);
    if (!normalized) return;
    if (SENSITIVE_PAYMENT_HEADER_PATTERN.test(normalized)) {
      unmappedColumns.push(header);
      return;
    }
    const field = IMPORT_FIELDS.find(
      (candidate) =>
        !claimedFields.has(candidate) && HEADER_ALIASES[candidate].includes(normalized),
    );
    if (field) {
      claimedFields.add(field);
      mapping.push({ field, header, columnIndex });
      return;
    }
    if (MEDICAL_HEADER_PATTERN.test(header)) {
      ignoredMedicalColumns.push(header);
      return;
    }
    const chosen = manual && Object.hasOwn(manual, header) ? manual[header] : undefined;
    // A later canonical column still owns its field: an earlier manual choice
    // must never steal email/name from the source system's recognized header.
    if (
      chosen &&
      MANUAL_MAPPABLE_FIELDS.includes(chosen) &&
      !claimedFields.has(chosen) &&
      !headers.some((raw) => HEADER_ALIASES[chosen].includes(normalizeImportKey(raw)))
    ) {
      claimedFields.add(chosen);
      mapping.push({ field: chosen, header, columnIndex, manual: true });
      return;
    }
    const suggested = assistedField(assist, header, claimedFields);
    if (suggested) {
      claimedFields.add(suggested);
      mapping.push({ field: suggested, header, columnIndex, assisted: true });
      return;
    }
    unmappedColumns.push(header);
  });
  // A card column Claude matched is not the old system's word: no card from
  // this file lands verified (see `ImportAssist`).
  const manuallyMapped = mapping.some((entry) => entry.manual);
  const assistedCards =
    manuallyMapped || mapping.some((entry) => entry.assisted && CARD_FIELDS.has(entry.field));
  return { mapping, unmappedColumns, ignoredMedicalColumns, assistedCards, manuallyMapped };
}
