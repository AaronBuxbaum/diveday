/**
 * Contact CSV importer — the intake side of the portability wedge
 * (docs/product/competitive-strategy.md; the export ADR
 * 20260722-full-shop-export names this file's schema as the contract it
 * reuses). Framework-free and DB-free on purpose: the same preparation runs in
 * the browser for an instant preview and again on the server before a single
 * row is written, so the safety rules below are enforced in one place and
 * cannot be talked out of by the client.
 *
 * The rules are honesty, made mechanical:
 *   - An imported certification lands **verified and flagged imported** (ADR
 *     20260724-import-verified-cards): DiveDay assumes a card already in the
 *     shop's system was checked there, trusts it, and surfaces a one-tap staff
 *     confirm instead of re-capturing it as an unverified claim. The imported
 *     marker stays forever so it is never mistaken for a card this shop carded
 *     on sight; card expiry and fill-time re-checks still apply.
 *   - We never fabricate a card number. No number on the row → no card, and we
 *     say so — a made-up identifier would collide, and a card with no evidence
 *     is worse than no card.
 *   - A row that says the diver already accepted a waiver at the prior shop is
 *     trusted here too (ADR 20260724-import-waiver-acceptance, product-owner
 *     decision recorded in docs/product/human-decisions/) — including its
 *     medical clearance. This is a deliberate reversal of the original
 *     fail-closed rule: the resulting record satisfies the waiver gate exactly
 *     like any other completed record, but is marked `imported` everywhere it
 *     shows so it is never confused with a release DiveDay itself watched a
 *     diver sign or a staff-witnessed paper copy.
 *   - Structured medical *answers* (individual questionnaire responses) are
 *     never imported and never fabricated — there is no source shape that
 *     maps onto this shop's own questionnaire. Only the accept/no-review-needed
 *     outcome is trusted, per the row above.
 *   - A nitrox card imports verified and flagged imported like any level card,
 *     and only against a real card number. Boarding clears immediately, but the
 *     actual enriched-air *fill* — the highest-consequence gate, and one no card
 *     expiry backstops — waits for a staff confirm that carries an explicit card
 *     sighting (`reviewedAt`; H-20260725-two-findings-dive-domain); an imported-but-unconfirmed card gives plain
 *     air (src/db/gear/nitrox.ts). A card entered by hand is unaffected.
 *   - A specialty card (deep, wreck, night, drysuit) imports the same way, and
 *     is the strictest of the three (ADR 20260725-import-specialty-cards):
 *     verified and flagged, but the specialty *gate* stays shut until a staffer
 *     confirms they have seen the card, because a specialty authorizes a materially
 *     riskier dive (deep gates depth past 18 m). An agency number identifies the
 *     diver, not the card, so a cell naming "Deep, Wreck" becomes both cards under
 *     that one number — a specialty card is keyed on the specialty too.
 *   - A technical or overhead-environment rating (Advanced Nitrox, Trimix, CCR,
 *     cave, deco procedures…) is **never** bent onto the recreational ladder. It
 *     imports as nothing and says so: a ladder card clears its gate on `status`
 *     alone, so reading "Advanced Nitrox" as Advanced Open Water — which the bare
 *     `/advanced/` rule used to do — hands out a clearance nobody granted.
 *   - A card's expiry comes across when the row carries a real calendar date,
 *     including one already in the past — an expired card on file is a fact
 *     readiness must see, and the alternative is a migrated card that looks
 *     valid forever.
 *   - A row that records a past booking becomes a **prior visit** (ADR
 *     20260725-import-prior-visits): one inert history row per booking the old
 *     system held, never a `trips`/`bookings` row. It needs a readable date or
 *     it is declined — a visit with no date can't be placed on a timeline, and
 *     no date is invented. The source's status word and money text are carried
 *     verbatim and un-mapped, because a booking is not a dive and the amount is
 *     display-only. Nothing here feeds a gate or capacity. A booking dated
 *     after the shop's today is not a visit: the preview lists it as a seat
 *     sold elsewhere, and nothing is written for it.
 *   - A source payment/refund or receipt becomes separate, **unverified
 *     imported payment history** (ADR 20260816-imported-payment-history-is-evidence).
 *     It never creates an order, a Stripe charge, a booking payment, or a
 *     payment credential. Only a source amount with a clear supported currency
 *     can contribute to the import-labelled financial aggregate; the raw label
 *     and all ambiguous rows remain visible in Orders without changing totals.
 *
 * The published honesty table (IMPORT_HONESTY_TABLE) states the same scope in
 * the shop owner's language; keep the two in step.
 *
 * The door: everything outside this folder imports `@/lib/records/import`; the
 * siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `fields.ts` | the limits, the fields, header aliases and the honesty table |
 * | `csv.ts` | parsing the file |
 * | `types.ts` | prepared rows, issues and the fatal refusals |
 * | `payments.ts` | imported payment history and the dedupe keys |
 * | `cards.ts` | agencies, levels, specialties and card cells |
 * | `cells.ts` | free text, sizes and echoed cells |
 * | `mapping.ts` | mapping headers to fields, by hand or assisted |
 * | `contacts.ts` | `prepareContactImport` |
 */

export { isTechnicalCertName, normalizeLevel } from "./cards";
export { prepareContactImport } from "./contacts";
export { parseCsv, widestRow } from "./csv";
export {
  IMPORT_AGENCIES,
  IMPORT_FIELDS,
  IMPORT_HONESTY_TABLE,
  IMPORT_LEVELS,
  type ImportAgency,
  type ImportField,
  type ImportLevel,
  type ImportScopeRowId,
  importFieldForHeader,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_CELL_LENGTH,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
} from "./fields";
export {
  ASSIST_MAPPABLE_FIELDS,
  assistLevelKey,
  type ImportAssist,
  MANUAL_MAPPABLE_FIELDS,
  type ManualImportMapping,
  unclaimedImportHeaders,
} from "./mapping";
export {
  importedPaymentDirection,
  importedPaymentHistoryDedupeKey,
  parseImportedMoney,
  priorVisitDedupeKey,
} from "./payments";
export type {
  ColumnMapping,
  ImportFatal,
  ImportFatalCode,
  ImportFatalParams,
  ImportIssue,
  ImportIssueCode,
  ImportIssueParams,
  PreparedBookingAfterToday,
  PreparedCardStatus,
  PreparedCert,
  PreparedImport,
  PreparedImportedPaymentHistory,
  PreparedNitrox,
  PreparedRow,
  PreparedSpecialty,
  PreparedVisit,
  PreparedWaiver,
} from "./types";
