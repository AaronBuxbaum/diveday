"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { type ComponentProps, useActionState, useRef, useState, useTransition } from "react";
import { callAction } from "@/components/call-action";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { ChoiceFieldset, controlClass, Field, FormStatus } from "@/components/ui/form";
import { useHydrated } from "@/components/use-hydrated";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { importAssistSample } from "@/lib/ai/assists/import-mapping";
import { isOneOf } from "@/lib/platform/is-one-of";
import {
  IMPORT_FIELDS,
  type ImportAssist,
  MANUAL_MAPPABLE_FIELDS,
  type ManualImportMapping,
  type PreparedImport,
  prepareContactImport,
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
  const [fileReadFailed, setFileReadFailed] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [csvText, setCsvText] = useState("");
  const [prepared, setPrepared] = useState<PreparedImport | null>(null);
  // Claude's mapping for this file, once asked for, and whether asking found nothing.
  const [matches, setMatches] = useState<Awaited<
    ReturnType<typeof previewContactImportAction>
  > | null>(null);
  const [checkingMatches, startCheckingMatches] = useTransition();
  const [manual, setManual] = useState<ManualImportMapping>({});
  const [mapped, setMapped] = useState<ImportAssist | null>(null);
  const [mapNothing, setMapNothing] = useState(false);
  const [mapping, startMapping] = useTransition();
  // Bumped whenever the file in hand changes.
  const fileGeneration = useRef(0);
  const hydrated = useHydrated();

  async function onFile(file: File | undefined) {
    if (!file) return;
    const generation = ++fileGeneration.current;
    setFileName(file.name);
    setPrepared(null);
    setCsvText("");
    setMapped(null);
    setManual({});
    setMatches(null);
    setFileReadFailed(false);
    let text: string;
    try {
      text = await file.text();
    } catch {
      if (generation === fileGeneration.current) setFileReadFailed(true);
      return;
    }
    if (generation !== fileGeneration.current) return;
    setFileName(file.name);
    setCsvText(text);
    // The preview's today; the commit re-reads it on the server.
    setPrepared(prepareContactImport(text, { today: calendarDateInTimezone(nowDate(), timeZone) }));
    setMapped(null);
    setManual({});
    setMatches(null);
    setMapNothing(false);
  }

  // Offered only when the file has a column or a level spelling the importer
  // could not read on its own, and the shop's assists are on.
  const canMap =
    assist !== undefined &&
    prepared !== null &&
    !prepared.fatal &&
    mapped === null &&
    importAssistSample(csvText) !== null;

  function mapColumns() {
    if (!assist) return;
    const text = csvText;
    const generation = fileGeneration.current;
    startMapping(async () => {
      let answer: ImportAssist | null = null;
      try {
        answer = await assist(text);
      } catch {
        answer = null;
      }
      if (generation !== fileGeneration.current) return;
      const useful =
        answer && (Object.keys(answer.headers).length > 0 || Object.keys(answer.levels).length > 0);
      if (!answer || !useful) {
        setMapNothing(true);
        return;
      }
      fileGeneration.current += 1;
      setMapped(answer);
      setMatches(null);
      // The same preparation the confirm re-runs on the server with this mapping.
      setPrepared(
        prepareContactImport(text, {
          today: calendarDateInTimezone(nowDate(), timeZone),
          assist: answer,
          manual,
        }),
      );
    });
  }

  function checkMatches() {
    const generation = fileGeneration.current;
    const data = new FormData();
    data.set("csv", csvText);
    data.set("manual", JSON.stringify(manual));
    if (mapped) data.set("assist", JSON.stringify(mapped));
    startCheckingMatches(async () => {
      const call = await callAction(() => previewContactImportAction(data));
      if (generation === fileGeneration.current)
        setMatches(call.ok ? call.value : { status: "error" });
    });
  }

  function matchColumn(header: string, field: string) {
    // A revised preview is a different request, including while a prior import is finishing.
    fileGeneration.current += 1;
    const next = { ...manual };
    if (isOneOf(IMPORT_FIELDS, field)) next[header] = field;
    else delete next[header];
    setManual(next);
    setMatches(null);
    setPrepared(
      prepareContactImport(csvText, {
        today: calendarDateInTimezone(nowDate(), timeZone),
        assist: mapped ?? undefined,
        manual: next,
      }),
    );
  }

  const showResult = state.status === "done" && state.requestId === String(fileGeneration.current);
  const columns =
    prepared && (!prepared.fatal || prepared.fatal.code === "no_name_column")
      ? manualImportColumns(csvText)
      : [];
  const recovery =
    prepared && !prepared.fatal
      ? importRecoveryCsv(
          csvText,
          prepared,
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
          {fileName
            ? t("settings.import.wizard.chooseDifferentFile")
            : t("settings.import.wizard.chooseFile")}
          <input
            type="file"
            accept=".csv,text/csv"
            data-hydrated={hydrated ? "true" : "false"}
            className="sr-only"
            onChange={(event) => onFile(event.target.files?.[0])}
          />
        </label>
        {fileName ? <span className="text-sm text-muted">{fileName}</span> : null}
      </div>

      <FormStatus tone="danger" className="mt-3">
        {fileReadFailed
          ? t("settings.import.wizard.fileReadFailed")
          : prepared?.fatal
            ? t(ERROR_KEYS[prepared.fatal.code], prepared.fatal.params ?? {})
            : undefined}
      </FormStatus>

      {columns.length > 0 ? (
        <ChoiceFieldset className="mt-4" legend={t("settings.import.wizard.manualMapping")}>
          <div className="grid gap-3 sm:grid-cols-2">
            {columns.map((header) => (
              <Field key={header} label={header}>
                <select
                  className={controlClass}
                  value={manual[header] ?? ""}
                  onChange={(event) => matchColumn(header, event.target.value)}
                >
                  <option value="">{t("settings.import.wizard.ignoreColumn")}</option>
                  {MANUAL_MAPPABLE_FIELDS.filter(
                    (field) =>
                      !prepared?.mapping.some(
                        (entry) => entry.field === field && entry.header !== header,
                      ),
                  ).map((field) => (
                    <option key={field} value={field}>
                      {t(`settings.import.wizard.fieldLabels.${field}`)}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
        </ChoiceFieldset>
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

      {canMap ? (
        <div className="mt-4 grid gap-1">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={mapColumns}
              disabled={mapping}
              aria-busy={mapping || undefined}
              className={buttonClass({ variant: "ghost", size: "sm", busy: mapping })}
            >
              {mapping ? t("assistsFront.import.mapping") : t("assistsFront.import.map")}
            </button>
            {mapNothing ? (
              <span className="text-sm text-muted">{t("assistsFront.import.mapNothing")}</span>
            ) : null}
          </div>
          <p className="text-xs text-muted">{t("assistsFront.import.mapHint")}</p>
        </div>
      ) : null}

      {prepared && !prepared.fatal && !showResult ? (
        <div className="mt-4 space-y-2">
          <button
            type="button"
            disabled={checkingMatches}
            onClick={checkMatches}
            className={buttonClass({ variant: "secondary", busy: checkingMatches })}
          >
            {checkingMatches
              ? t("settings.import.wizard.checkingMatches")
              : t("settings.import.wizard.checkMatches")}
          </button>
          <p className="text-xs text-muted">{t("settings.import.wizard.matchesStale")}</p>
          <FormStatus tone="danger">
            {matches?.status === "error" ? t("settings.import.wizard.matchFailed") : undefined}
          </FormStatus>
        </div>
      ) : null}

      {prepared && !prepared.fatal ? (
        <ImportPreview
          prepared={prepared}
          outcomes={matches?.status === "ready" ? matches.rows : undefined}
          previewRows={previewRows}
          hiddenRows={hiddenRows}
          sourceSystem={sourceSystem ?? t("settings.import.wizard.oldSystem")}
          showResult={showResult}
          formAction={formAction}
          csvText={csvText}
          manual={manual}
          requestId={String(fileGeneration.current)}
          state={state}
          assistJson={assist && mapped ? JSON.stringify(mapped) : undefined}
          locale={locale}
        />
      ) : null}

      {showResult && state.status === "done" ? (
        <ImportResult state={state} locale={locale} diversHref={diversHref} />
      ) : null}
    </SectionCard>
  );
}
