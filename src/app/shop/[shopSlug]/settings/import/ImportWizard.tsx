"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { type ComponentProps, useActionState, useReducer, useTransition } from "react";
import { callAction } from "@/components/call-action";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { ChoiceFieldset, controlClass, Field, FormStatus } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useHydrated } from "@/components/use-hydrated";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { importAssistSample } from "@/lib/ai/assists/import-mapping";
import {
  type ImportAssist,
  MANUAL_MAPPABLE_FIELDS,
  type ManualImportMapping,
  type PreparedImport,
} from "@/lib/records/import";
import { importRecoveryCsv, manualImportColumns } from "@/lib/records/import-manual-mapping";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  type ImportActionState,
  importContactsAction,
  previewContactImportAction,
} from "./actions";
import { ERROR_KEYS, ImportPreview, PREVIEW_LIMIT } from "./ImportPreview";
import { ImportResult } from "./ImportResult";
import { importDraftReducer, NO_IMPORT } from "./import-file";

export type ImportWizardAssist = (csv: string) => Promise<ImportAssist | null>;

export function ImportWizard(props: ComponentProps<typeof ImportWizardVisit>) {
  return <ImportWizardVisit key={useRouter().bfcacheId} {...props} />;
}

function ImportWizardVisit({
  diversHref,
  intro,
  sourceSystem,
  locale,
  assist,
  timeZone,
}: {
  diversHref: string;
  /** Rendered on the server via `t.rich` for the embedded `contacts.csv` mono span. */
  intro: ReactNode;
  sourceSystem?: string;
  /**
   * The reader's negotiated locale, for the one list this component joins
   * itself. Passed down rather than left to the runtime default, which in a
   * browser is the *device's* language and not the one the page is written in.
   */
  locale: string;
  assist?: ImportWizardAssist;
  /** The shop's timezone: a booking after the shop's today is listed, never filed as a visit. */
  timeZone: string;
}) {
  const t = useStaffTranslations();
  const [state, formAction] = useActionState<ImportActionState, FormData>(importContactsAction, {
    status: "idle",
  });
  const hydrated = useHydrated();
  const draft = useImportDraft(assist, timeZone);
  const { revision, file, read, prepared, manual, matches } = draft;

  const showResult = state.status === "done" && state.requestId === String(revision);
  const columns =
    read && (!read.prepared.fatal || read.prepared.fatal.code === "no_name_column")
      ? manualImportColumns(read.csv)
      : [];
  const recovery =
    read && !read.prepared.fatal
      ? importRecoveryCsv(
          read.csv,
          read.prepared,
          matches?.status === "ready"
            ? matches.rows.filter((row) => row.outcome === "conflict").map((row) => row.rowNumber)
            : [],
        )
      : null;
  const hasManual = prepared?.mapping.some((entry) => entry.manual) ?? false;
  const previewRows = prepared?.rows.slice(0, PREVIEW_LIMIT) ?? [];
  const hiddenRows = (prepared?.rows.length ?? 0) - previewRows.length;

  return (
    <SectionCard padding="lg" title={t("settings.import.wizard.heading")} description={intro}>
      <div className="flex flex-wrap items-center gap-3">
        <label className={buttonClass({ variant: "secondary", className: "cursor-pointer" })}>
          {file.at !== "none"
            ? t("settings.import.wizard.chooseDifferentFile")
            : t("settings.import.wizard.chooseFile")}
          <input
            type="file"
            accept=".csv,text/csv"
            data-hydrated={hydrated ? "true" : "false"}
            className="sr-only"
            onChange={(event) => draft.onFile(event.target.files?.[0])}
          />
        </label>
        {file.at !== "none" ? <span className="text-sm text-muted">{file.name}</span> : null}
      </div>

      <FormStatus tone="danger" className="mt-3">
        {file.at === "unreadable"
          ? t("settings.import.wizard.fileReadFailed")
          : prepared?.fatal
            ? t(ERROR_KEYS[prepared.fatal.code], prepared.fatal.params ?? {})
            : undefined}
      </FormStatus>

      {columns.length > 0 ? (
        <ManualColumns
          columns={columns}
          manual={manual}
          mapping={prepared?.mapping ?? []}
          match={draft.match}
        />
      ) : null}
      {hasManual ? (
        <p className="mt-3 text-sm text-warning">
          {t("settings.import.wizard.manualEvidenceNotice")}
        </p>
      ) : null}
      {recovery ? (
        <a
          className={buttonClass({ variant: "ghost", className: "mt-3" })}
          href={`data:text/csv;charset=utf-8,${encodeURIComponent(recovery)}`}
          download="diveday-import-corrections.csv"
        >
          {t("settings.import.wizard.recoveryDownload")}
        </a>
      ) : null}

      {draft.canMap ? (
        <MapWithClaude
          mapping={draft.mapping}
          mapColumns={draft.mapColumns}
          foundNothing={read?.assist.at === "nothing"}
        />
      ) : null}

      {prepared && !prepared.fatal && !showResult ? (
        <CheckMatches
          checking={draft.checkingMatches}
          check={draft.checkMatches}
          failed={matches?.status === "error"}
        />
      ) : null}

      {read && !read.prepared.fatal ? (
        <ImportPreview
          prepared={read.prepared}
          outcomes={matches?.status === "ready" ? matches.rows : undefined}
          previewRows={previewRows}
          hiddenRows={hiddenRows}
          sourceSystem={sourceSystem ?? t("settings.import.wizard.oldSystem")}
          showResult={showResult}
          formAction={formAction}
          csvText={read.csv}
          manual={manual}
          requestId={String(revision)}
          state={state}
          assistJson={
            assist && read.assist.at === "mapped" ? JSON.stringify(read.assist.answer) : undefined
          }
          locale={locale}
        />
      ) : null}

      {showResult && state.status === "done" ? (
        <ImportResult state={state} locale={locale} diversHref={diversHref} />
      ) : null}
    </SectionCard>
  );
}

function ManualColumns({
  columns,
  manual,
  mapping,
  match,
}: {
  columns: readonly string[];
  manual: ManualImportMapping;
  mapping: PreparedImport["mapping"];
  match: (header: string, field: ManualField | null) => void;
}) {
  const t = useStaffTranslations();
  return (
    <ChoiceFieldset className="mt-4" legend={t("settings.import.wizard.manualMapping")}>
      <div className="grid gap-3 sm:grid-cols-2">
        {columns.map((header) => (
          <Field key={header} label={header}>
            <Select
              className={controlClass}
              value={manual[header] ?? ""}
              onChange={(event) =>
                match(
                  header,
                  MANUAL_MAPPABLE_FIELDS.find((field) => field === event.target.value) ?? null,
                )
              }
            >
              <option value="">{t("settings.import.wizard.ignoreColumn")}</option>
              {MANUAL_MAPPABLE_FIELDS.filter(
                (field) =>
                  !mapping.some((entry) => entry.field === field && entry.header !== header),
              ).map((field) => (
                <option key={field} value={field}>
                  {t(`settings.import.wizard.fieldLabels.${field}`)}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
    </ChoiceFieldset>
  );
}

function MapWithClaude({
  mapping,
  mapColumns,
  foundNothing,
}: {
  mapping: boolean;
  mapColumns: () => void;
  foundNothing: boolean;
}) {
  const t = useStaffTranslations();
  return (
    <div className="mt-4 grid gap-1">
      <div className="flex flex-wrap items-center gap-3">
        <TapButton
          onClick={mapColumns}
          disabled={mapping}
          aria-busy={mapping || undefined}
          className={buttonClass({ variant: "ghost", size: "sm", busy: mapping })}
        >
          {mapping ? t("assistsFront.import.mapping") : t("assistsFront.import.map")}
        </TapButton>
        {foundNothing ? (
          <span className="text-sm text-muted">{t("assistsFront.import.mapNothing")}</span>
        ) : null}
      </div>
      <p className="text-xs text-muted">{t("assistsFront.import.mapHint")}</p>
    </div>
  );
}

function CheckMatches({
  checking,
  check,
  failed,
}: {
  checking: boolean;
  check: () => void;
  failed: boolean;
}) {
  const t = useStaffTranslations();
  return (
    <div className="mt-4 space-y-2">
      <TapButton
        disabled={checking}
        onClick={check}
        className={buttonClass({ variant: "secondary", busy: checking })}
      >
        {checking
          ? t("settings.import.wizard.checkingMatches")
          : t("settings.import.wizard.checkMatches")}
      </TapButton>
      <p className="text-xs text-muted">{t("settings.import.wizard.matchesStale")}</p>
      <FormStatus tone="danger">
        {failed ? t("settings.import.wizard.matchFailed") : undefined}
      </FormStatus>
    </div>
  );
}

type ManualField = (typeof MANUAL_MAPPABLE_FIELDS)[number];

function useImportDraft(assist: ImportWizardAssist | undefined, timeZone: string) {
  const [{ revision, file }, change] = useReducer(importDraftReducer, NO_IMPORT);
  const read = file.at === "read" ? file : null;
  const prepared = read?.prepared ?? null;
  const manual = read?.manual ?? {};
  const matches = read?.matches ?? null;
  const [checkingMatches, startCheckingMatches] = useTransition();
  const [mapping, startMapping] = useTransition();
  // The preview's today; the commit re-reads it on the server.
  const today = () => calendarDateInTimezone(nowDate(), timeZone);

  async function onFile(source: File | undefined) {
    if (!source) return;
    change({ type: "chosen", source });
    try {
      change({ type: "read", source, csv: await source.text(), today: today() });
    } catch {
      change({ type: "refused", source });
    }
  }

  // Offered only when the file has a column or a level spelling the importer
  // could not read on its own, and the shop's assists are on.
  const canMap =
    assist !== undefined &&
    read !== null &&
    !read.prepared.fatal &&
    read.assist.at !== "mapped" &&
    importAssistSample(read.csv) !== null;

  function mapColumns() {
    if (!assist || !read) return;
    const { csv } = read;
    startMapping(async () => {
      const call = await callAction(() => assist(csv));
      const answer = call.ok ? call.value : null;
      change({ type: "assistAnswered", revision, answer, today: today() });
    });
  }

  function checkMatches() {
    if (!read) return;
    const data = new FormData();
    data.set("csv", read.csv);
    data.set("manual", JSON.stringify(read.manual));
    if (read.assist.at === "mapped") data.set("assist", JSON.stringify(read.assist.answer));
    startCheckingMatches(async () => {
      const call = await callAction(() => previewContactImportAction(data));
      change({
        type: "matchesAnswered",
        revision,
        matches: call.ok ? call.value : { status: "error" },
      });
    });
  }

  const match = (header: string, field: ManualField | null) =>
    change({ type: "columnMatched", header, field, today: today() });

  return {
    revision,
    file,
    read,
    prepared,
    manual,
    matches,
    checkingMatches,
    mapping,
    canMap,
    onFile,
    mapColumns,
    checkMatches,
    match,
  };
}
