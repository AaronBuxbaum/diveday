"use client";

import { ShopStat } from "@/components/ShopPageHeader";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { byPlace } from "@/components/ui/by-place";
import { FormStatus } from "@/components/ui/form";
import { Table, TBody, Td, THead, Th } from "@/components/ui/table";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type {
  ImportIssue,
  ImportIssueCode,
  ManualImportMapping,
  PreparedImport,
} from "@/lib/records/import";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import type { ImportActionErrorCode, ImportActionState } from "./actions";

const ISSUE_KEYS: Record<ImportIssueCode, StaffMessageKey> = {
  email_invalid: "settings.import.issues.emailInvalid",
  card_marked_unverified: "settings.import.issues.cardMarkedUnverified",
  specialty_not_gated: "settings.import.issues.specialtyNotGated",
  specialty_no_card_number: "settings.import.issues.specialtyNoCardNumber",
  specialty_imported_verified: "settings.import.issues.specialtyImportedVerified",
  specialty_imported_pending: "settings.import.issues.specialtyImportedPending",
  agency_unrecognized: "settings.import.issues.agencyUnrecognized",
  level_names_specialty: "settings.import.issues.levelNamesSpecialty",
  level_is_technical: "settings.import.issues.levelIsTechnical",
  level_not_gated: "settings.import.issues.levelNotGated",
  level_no_card_number: "settings.import.issues.levelNoCardNumber",
  cert_imported_verified: "settings.import.issues.certImportedVerified",
  cert_imported_pending: "settings.import.issues.certImportedPending",
  nitrox_imported_verified: "settings.import.issues.nitroxImportedVerified",
  nitrox_imported_pending: "settings.import.issues.nitroxImportedPending",
  nitrox_no_card_number: "settings.import.issues.nitroxNoCardNumber",
  waiver_date_invalid: "settings.import.issues.waiverDateInvalid",
  waiver_date_future: "settings.import.issues.waiverDateFuture",
  waiver_imported: "settings.import.issues.waiverImported",
  dob_invalid: "settings.import.issues.dobInvalid",
  visit_date_unreadable: "settings.import.issues.visitDateUnreadable",
  visit_no_reference: "settings.import.issues.visitNoReference",
  visit_no_date: "settings.import.issues.visitNoDate",
  payment_history_date_unreadable: "settings.import.issues.paymentHistoryDateUnreadable",
  payment_history_no_date: "settings.import.issues.paymentHistoryNoDate",
  no_name: "settings.import.issues.noName",
  manual_identity_conflict: "settings.import.issues.manualIdentityConflict",
  merged_duplicate: "settings.import.issues.mergedDuplicate",
  no_email_new_record: "settings.import.issues.noEmailNewRecord",
  size_too_long: "settings.import.issues.sizeTooLong",
};

export const ERROR_KEYS: Record<ImportActionErrorCode, StaffMessageKey> = {
  not_owner_or_manager: "settings.import.errors.notOwnerOrManager",
  csv_required: "settings.import.errors.csvRequired",
  invalid_mapping: "settings.import.errors.invalidMapping",
  no_importable_rows: "settings.import.errors.noImportableRows",
  file_too_large: "settings.import.errors.fileTooLarge",
  file_empty: "settings.import.errors.fileEmpty",
  too_many_columns: "settings.import.errors.tooManyColumns",
  too_many_rows: "settings.import.errors.tooManyRows",
  cell_too_long_header: "settings.import.errors.cellTooLongHeader",
  cell_too_long_row: "settings.import.errors.cellTooLongRow",
  no_name_column: "settings.import.errors.noNameColumn",
};

/**
 * One issue's placeholder values, with `field` resolved from the `ImportField` code to the column
 * label this staffer is already reading on the mapping table above.
 */
function issueValues(
  t: StaffTranslator,
  params: ImportIssue["params"],
): Record<string, string | number> {
  if (!params) return {};
  const { field, ...rest } = params;
  const values = field
    ? { ...rest, field: t(`settings.import.wizard.fieldLabels.${field}`) }
    : rest;
  return values as Record<string, string | number>;
}

export const PREVIEW_LIMIT = 60;
const issueTone: Record<"error" | "warning" | "info", string> = {
  error: "text-danger",
  warning: "text-warning",
  info: "text-muted",
};

/**
 * The parsed file as the staffer is asked to confirm it: the column mapping, the
 * notices, the totals, the first rows, and the import button. Runs in the
 * browser off the wizard's state; it holds none of its own.
 */
export function ImportPreview({
  prepared,
  outcomes,
  previewRows,
  hiddenRows,
  sourceSystem,
  showResult,
  formAction,
  csvText,
  manual,
  requestId,
  state,
  assistJson,
  locale,
}: {
  prepared: PreparedImport;
  outcomes:
    | {
        rowNumber: number;
        outcome: "create" | "update" | "merge" | "skip" | "conflict";
        visitOutcome?: "add" | "existing" | "duplicate" | "skip";
      }[]
    | undefined;
  previewRows: PreparedImport["rows"];
  hiddenRows: number;
  sourceSystem: string;
  showResult: boolean;
  formAction: (formData: FormData) => void;
  csvText: string;
  manual: ManualImportMapping;
  requestId: string;
  state: ImportActionState;
  assistJson: string | undefined;
  /** The reader's locale, for the dates of bookings after today. */
  locale: string;
}) {
  const t = useStaffTranslations();
  const { conflictCount, importableCount } = previewImportCounts(prepared, outcomes);
  const anyAssisted = prepared.mapping.some((entry) => entry.assisted);
  // The count is the importer's own total; the rows are only for the list.
  const afterTodayCount = prepared.totals.bookingsAfterToday;
  const listedAfterToday = prepared.rows
    .filter((row) => row.action !== "skip" && row.bookingAfterToday !== null)
    .slice(0, PREVIEW_LIMIT);
  const unlistedAfterToday = afterTodayCount - listedAfterToday.length;
  return (
    <div className="mt-6">
      <ImportIdentityConflictNotice count={conflictCount} />
      <div className="flex flex-wrap gap-2">
        {prepared.mapping.map((entry) => (
          <span
            key={entry.field}
            className="inline-flex items-baseline gap-1.5 rounded-full bg-surface-sunken px-3 py-1 text-xs"
            title={t("settings.import.wizard.columnTitle", { header: entry.header })}
          >
            <span className="font-medium text-foreground">
              {entry.assisted && assistJson
                ? t("assistsFront.import.suggested", {
                    field: t(`settings.import.wizard.fieldLabels.${entry.field}`),
                  })
                : t(`settings.import.wizard.fieldLabels.${entry.field}`)}
            </span>
            <span className="font-mono text-muted">{entry.header}</span>
          </span>
        ))}
      </div>

      {anyAssisted && assistJson ? (
        <p className="mt-3 text-sm text-muted">{t("assistsFront.import.pendingCards")}</p>
      ) : null}
      {prepared.ignoredMedicalColumns.length > 0 ? (
        <p className="mt-3 text-sm text-warning">
          {t("settings.import.wizard.ignoredMedicalColumns", {
            columns: prepared.ignoredMedicalColumns.join(", "),
          })}
        </p>
      ) : null}
      {prepared.totals.withWaiver > 0 ? (
        <p className="mt-3 text-sm text-warning">
          {t("settings.import.wizard.waiverRowsNotice", { count: prepared.totals.withWaiver })}
        </p>
      ) : null}
      {prepared.totals.withVisit > 0 ? (
        <p className="mt-3 text-sm text-muted">
          {t("settings.import.wizard.visitRowsNotice", { count: prepared.totals.withVisit })}
        </p>
      ) : null}
      {afterTodayCount > 0 ? (
        <div className="mt-3 text-sm">
          <p id="import-bookings-after-today" className="text-warning">
            {t("settings.import.wizard.bookingsAfterToday", {
              count: afterTodayCount,
              system: sourceSystem,
            })}
          </p>
          <ul aria-labelledby="import-bookings-after-today" className="mt-1 space-y-0.5 text-muted">
            {listedAfterToday.map((row) => (
              <li key={row.rowNumber}>
                {[
                  row.bookingAfterToday
                    ? formatCalendarDate(row.bookingAfterToday.bookedFor, locale)
                    : null,
                  row.fullName,
                  row.bookingAfterToday?.title,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </li>
            ))}
          </ul>
          {unlistedAfterToday > 0 ? (
            <p className="mt-1 text-muted">
              {t("settings.import.wizard.bookingsAfterTodayMore", { count: unlistedAfterToday })}
            </p>
          ) : null}
        </div>
      ) : null}
      {prepared.totals.withPaymentHistory > 0 ? (
        <p className="mt-3 text-sm text-warning">
          {t("settings.import.wizard.paymentHistoryRowsNotice", {
            count: prepared.totals.withPaymentHistory,
          })}
        </p>
      ) : null}
      {prepared.unmappedColumns.length > 0 ? (
        <p className="mt-1 text-xs text-muted">
          {t("settings.import.wizard.unmappedColumns", {
            columns: prepared.unmappedColumns.join(", "),
          })}
        </p>
      ) : null}

      <ImportTotals totals={prepared.totals} />

      <p className="mt-4 text-sm font-medium text-muted sm:hidden">
        {t("settings.import.wizard.previewSwipeHint")}
      </p>
      <Table
        flush
        // Six equal tracks would give the row number as much room as the notes, folding a note
        // into a narrow column on a phone (`assist-import-mapping`).
        minWidth="56rem"
        shellClassName="mt-2 rounded-inset border border-border sm:mt-4"
      >
        <THead>
          <Th numeric className="w-14">
            {t("settings.import.wizard.table.rowNumber")}
          </Th>
          <Th>{t("settings.import.wizard.table.name")}</Th>
          <Th width="12rem">{t("settings.import.wizard.table.email")}</Th>
          <Th width="10rem">{t("settings.import.wizard.table.card")}</Th>
          <Th width="8rem">{t("settings.import.wizard.table.waiver")}</Th>
          <Th>{t("settings.import.wizard.table.notes")}</Th>
        </THead>
        <TBody>
          {previewRows.map((row) => (
            // Quiet ink rather than `opacity-60`: dimming the whole row would dim its "skipped"
            // chip with it, below the contrast floor for a row you are being asked to *check*.
            <tr key={row.rowNumber} className={row.action === "skip" ? "text-muted" : ""}>
              <Td numeric muted>
                {row.rowNumber}
              </Td>
              <Td>
                <RowMatchOutcome
                  outcome={outcomes?.find((entry) => entry.rowNumber === row.rowNumber)}
                />
                {row.fullName || (
                  <span className="text-danger">{t("settings.import.wizard.table.noName")}</span>
                )}
                {row.action === "skip" ? (
                  <span className="ms-2 whitespace-nowrap rounded bg-danger-tint px-1.5 py-0.5 text-xs text-danger">
                    {t("settings.import.wizard.table.skippedBadge")}
                  </span>
                ) : null}
                {row.action === "merge" ? (
                  <span className="ms-2 inline-block whitespace-nowrap rounded bg-surface-sunken px-1.5 py-0.5 text-xs text-muted">
                    {t("settings.import.wizard.table.mergedBadge", {
                      row: row.mergedIntoRow ?? "",
                    })}
                  </span>
                ) : null}
              </Td>
              <Td muted>{row.email ?? t("settings.import.wizard.table.emptyValue")}</Td>
              <Td muted>
                {row.cert || row.specialties.length > 0 ? (
                  <span className="flex flex-col gap-0.5">
                    {row.cert ? (
                      <span className="whitespace-nowrap">
                        {t("settings.import.wizard.table.certLine", {
                          level: row.cert.level.replaceAll("_", " "),
                          status:
                            row.cert.status === "verified"
                              ? t("settings.import.wizard.table.certImported")
                              : t("settings.import.wizard.table.certForReview"),
                        })}
                      </span>
                    ) : null}
                    {row.specialties.map((card) => (
                      <span key={card.specialty} className="whitespace-nowrap">
                        {t("settings.import.wizard.table.specialtyLine", {
                          specialty: card.specialty,
                          status:
                            card.status === "verified"
                              ? t("settings.import.wizard.table.certImported")
                              : t("settings.import.wizard.table.certForReview"),
                        })}
                      </span>
                    ))}
                  </span>
                ) : (
                  t("settings.import.wizard.table.emptyValue")
                )}
              </Td>
              <Td muted>
                {row.waiver ? (
                  <span className="whitespace-nowrap">
                    {t("settings.import.wizard.table.waiverAcceptedImported")}
                  </span>
                ) : (
                  t("settings.import.wizard.table.emptyValue")
                )}
              </Td>
              <Td>
                {row.issues.length === 0 && !row.notes ? (
                  <span className="text-muted">{t("settings.import.wizard.table.emptyValue")}</span>
                ) : (
                  <div className="space-y-1">
                    {row.notes ? (
                      <p className="text-xs text-foreground/80 line-clamp-2" title={row.notes}>
                        {row.notes}
                      </p>
                    ) : null}
                    {row.issues.length > 0 ? (
                      <ul className="space-y-0.5">
                        {byPlace(row.issues, (issue) => (
                          <li className={`text-xs ${issueTone[issue.level]}`}>
                            {t(ISSUE_KEYS[issue.code], issueValues(t, issue.params))}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                )}
              </Td>
            </tr>
          ))}
        </TBody>
      </Table>
      {hiddenRows > 0 ? (
        <p className="mt-2 text-xs text-muted">
          {t("settings.import.wizard.hiddenRowsNotice", {
            limit: PREVIEW_LIMIT,
            total: prepared.rows.length,
          })}
        </p>
      ) : null}

      {!showResult ? (
        // The import's own refusal moved inside this form, into the action row beside the button
        // that was pressed: a preview table of up to sixty rows sat between the two, so a banner
        // above it answered a tap the staffer had made a screenful below (see `FormStatus`,
        // components/ui/form.tsx).
        <ImportConfirmForm
          formAction={formAction}
          csvText={csvText}
          manual={manual}
          requestId={requestId}
          assistJson={assistJson}
          anyAssisted={anyAssisted}
          importableCount={importableCount}
          state={state}
        />
      ) : null}
    </div>
  );
}

function ImportTotals({ totals }: { totals: PreparedImport["totals"] }) {
  const t = useStaffTranslations();
  return (
    <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
      {[
        {
          label: t("settings.import.wizard.stats.diversInFile"),
          value: totals.importable,
        },
        // A certification export lists one row per card, so rows that add cards to a diver an
        // earlier row brought in are the norm, not duplicates to explain away.
        { label: t("settings.import.wizard.stats.extraCardRows"), value: totals.merged },
        { label: t("settings.import.wizard.stats.skipped"), value: totals.skipped },
        { label: t("settings.import.wizard.stats.cards"), value: totals.withCard },
        // "Specialties", not "Specialty cards": a two-line label grows
        // the whole row's label band (ShopStat lines the numbers up
        // across it), so the short word keeps the row one line tall.
        {
          label: t("settings.import.wizard.stats.specialties"),
          value: totals.withSpecialty,
        },
        {
          label: t("settings.import.wizard.stats.nitroxCards"),
          value: totals.withNitrox,
        },
        { label: t("settings.import.wizard.stats.waivers"), value: totals.withWaiver },
        { label: t("settings.import.wizard.stats.pastVisits"), value: totals.withVisit },
        {
          label: t("settings.import.wizard.stats.paymentHistory"),
          value: totals.withPaymentHistory,
        },
        ...(totals.withNotes > 0
          ? [
              {
                label: t("settings.import.wizard.stats.internalNotes"),
                value: totals.withNotes,
              },
            ]
          : []),
      ].map((stat) => (
        // `inset`: these tiles sit inside the wizard's own card, so they
        // take the sunken tile rather than stacking card on card.
        <ShopStat
          key={stat.label}
          variant="inset"
          definition
          label={stat.label}
          value={stat.value}
        />
      ))}
    </dl>
  );
}

function ImportConfirmForm({
  formAction,
  csvText,
  manual,
  requestId,
  assistJson,
  anyAssisted,
  importableCount,
  state,
}: {
  formAction: (formData: FormData) => void;
  csvText: string;
  manual: ManualImportMapping;
  requestId: string;
  assistJson: string | undefined;
  anyAssisted: boolean;
  importableCount: number;
  state: ImportActionState;
}) {
  const t = useStaffTranslations();
  return (
    <form action={formAction} className="mt-5 flex flex-wrap items-center gap-3">
      <input type="hidden" name="csv" value={csvText} />
      <input type="hidden" name="requestId" value={requestId} />
      {Object.keys(manual).length > 0 ? (
        <input type="hidden" name="manual" value={JSON.stringify(manual)} />
      ) : null}
      {assistJson && anyAssisted ? <input type="hidden" name="assist" value={assistJson} /> : null}
      <SubmitButton
        pendingLabel={t("words.busy.importing")}
        disabled={importableCount === 0}
        className={buttonClass()}
      >
        {t("settings.import.wizard.submit", { count: importableCount })}
      </SubmitButton>
      <FormStatus tone="danger">
        {state.status === "error" ? t(ERROR_KEYS[state.code], state.params ?? {}) : undefined}
      </FormStatus>
    </form>
  );
}

function ImportIdentityConflictNotice({ count }: { count: number }) {
  const t = useStaffTranslations();
  return count > 0 ? (
    <p className="mb-3 text-sm">
      {t("settings.import.wizard.result.identityConflicts", { count })}
    </p>
  ) : null;
}
function previewImportCounts(
  prepared: PreparedImport,
  outcomes?: { rowNumber: number; outcome: string }[],
) {
  const conflicts = new Set(
    outcomes?.filter((row) => row.outcome === "conflict").map((row) => row.rowNumber),
  );
  return {
    conflictCount: conflicts.size,
    importableCount: prepared.rows.filter(
      (row) => row.action === "import" && !conflicts.has(row.rowNumber),
    ).length,
  };
}

function RowMatchOutcome({
  outcome,
}: {
  outcome:
    | {
        outcome: "create" | "update" | "merge" | "skip" | "conflict";
        visitOutcome?: "add" | "existing" | "duplicate" | "skip";
      }
    | undefined;
}) {
  const t = useStaffTranslations();
  if (!outcome) return null;
  return (
    <>
      <p className="text-xs text-muted">
        {t(`settings.import.wizard.outcomes.${outcome.outcome}`)}
      </p>
      {outcome.visitOutcome ? (
        <p className="text-xs text-muted">
          {t(`settings.import.wizard.visitOutcomes.${outcome.visitOutcome}`)}
        </p>
      ) : null}
    </>
  );
}
