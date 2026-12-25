import { useReducer, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { ChoiceRow, controlClass, Field } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { inspectComputerCsvColumns } from "@/lib/after-the-dive/computer-csv-columns";
import type { ComputerLogbookProvider } from "@/lib/after-the-dive/computer-import";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import {
  finishedMapping,
  type LogbookFilesEvent,
  logbookFilesReducer,
  MAPPED_FIELDS,
  MAX_MAPPED_BYTES,
  NO_FILES,
} from "./computer-csv-mapping";

const GUIDES: Record<ComputerLogbookProvider, string | null> = {
  generic: null,
  oceanic: "https://www.oceanicworldwide.com/faqs/",
  padi: "https://www.padi.com/scuba-diving-mobile-apps",
  ssi: "https://www.divessi.com/en/blog/blog/blog/scubapro-logtrak-myssi-app-integration-10251.html",
  garmin: "https://support.garmin.com/en-US/?faq=NxZWyZYGqL17VNBMKDUjb5",
  shearwater: "https://shearwater.com/pages/shearwater-cloud",
  subsurface: "https://subsurface-divelog.org/subsurface-user-manual/",
  suunto:
    "https://www.suunto.com/Support/faq-articles/suunto-app/what-type-of-files-can-i-export-from-the-suunto-app/",
};

/** Read bounded local bytes only; the server independently validates the selected mapping. */
function fileBytes(file: File): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () =>
      reader.result instanceof ArrayBuffer
        ? resolve(new Uint8Array(reader.result))
        : reject(new Error("file_not_read_as_bytes"));
    reader.readAsArrayBuffer(file);
  });
}

type LogbookFilesChange = Extract<LogbookFilesEvent, { type: "chosen" | "mappingToggled" }>;

export function useImportSource() {
  const [provider, setProvider] = useState<ComputerLogbookProvider>("generic");
  const [{ files, mapping }, dispatch] = useReducer(logbookFilesReducer, NO_FILES);

  function changeFiles(event: LogbookFilesChange) {
    dispatch(event);
    const { mapping: next } = logbookFilesReducer({ files, mapping }, event);
    if (next?.read.at !== "reading") return;
    const { file } = next.read;
    void fileBytes(file)
      .then((bytes) => {
        const headers = inspectComputerCsvColumns(bytes, MAX_MAPPED_BYTES);
        dispatch({ type: "headersRead", file, headers });
      })
      .catch(() => dispatch({ type: "headersRefused", file }));
  }

  const csvMapping = mapping && finishedMapping(mapping);
  return {
    provider,
    setProvider,
    files,
    chooseFiles: (chosen: File[]) => changeFiles({ type: "chosen", files: chosen }),
    mapping,
    toggleMapping: (on: boolean) => changeFiles({ type: "mappingToggled", on }),
    dispatch,
    valid: mapping === null || csvMapping !== null,
    options: { provider, ...(csvMapping ? { csvMapping } : {}) },
    resetSource: () => {
      setProvider("generic");
      dispatch({ type: "cleared" });
    },
  };
}

type Setup = ReturnType<typeof useImportSource>;
export function LogbookSource({ source, disabled }: { source: Setup; disabled: boolean }) {
  const t = useStaffTranslations();
  const guide = GUIDES[source.provider];
  return (
    <div className="space-y-3">
      <Field label={t("computerDives.provider")} htmlFor="computer-provider">
        <Select
          id="computer-provider"
          value={source.provider}
          disabled={disabled}
          className={controlClass}
          onChange={(event) => {
            const next = keysOf(GUIDES).find((known) => known === event.target.value);
            if (next) source.setProvider(next);
          }}
        >
          {keysOf(GUIDES).map((provider) => (
            <option key={provider} value={provider}>
              {t(`computerDives.providers.${provider}.label`)}
              {provider === "generic" ? "" : ` · ${t("computerDives.beta")}`}
            </option>
          ))}
        </Select>
      </Field>
      <p className="text-sm text-muted">{t(`computerDives.providers.${source.provider}.hint`)}</p>
      {guide ? (
        <a
          href={guide}
          target="_blank"
          rel="noreferrer"
          className={buttonClass({ variant: "link", size: "sm", flush: true })}
        >
          {t("computerDives.providerGuide")}
        </a>
      ) : null}
      <p className="text-sm text-muted">{t("computerDives.betaHint")}</p>
    </div>
  );
}

export function CsvMapping({ source, disabled }: { source: Setup; disabled: boolean }) {
  const t = useStaffTranslations();
  const { mapping, dispatch } = source;
  return (
    <div className="space-y-4">
      <ChoiceRow
        type="checkbox"
        checked={mapping !== null}
        disabled={disabled}
        onChange={(event) => source.toggleMapping(event.target.checked)}
      >
        {t("computerDives.mapCsv")}
      </ChoiceRow>
      {mapping ? (
        <div className="space-y-4">
          <p className="text-sm text-muted">{t("computerDives.mappingHint")}</p>
          {mapping.read.at === "reading" ? (
            <p role="status">{t("computerDives.mappingReading")}</p>
          ) : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {MAPPED_FIELDS.map((field) => (
              <ColumnField key={field} {...{ field, mapping, dispatch, disabled }} />
            ))}
            <Field label={t("computerDives.mapping.dateFormat")} htmlFor="csv-date-format">
              <Select
                id="csv-date-format"
                className={controlClass}
                value={mapping.dateFormat}
                required
                disabled={disabled}
                onChange={(event) => {
                  const next = event.target.value;
                  if (isOneOf(["", "iso", "dmy", "mdy"] as const, next))
                    dispatch({ type: "unitsChosen", units: { dateFormat: next } });
                }}
              >
                <option value="">{t("computerDives.mapping.chooseFormat")}</option>
                {(["iso", "dmy", "mdy"] as const).map((format) => (
                  <option key={format} value={format}>
                    {t(`computerDives.mapping.${format}`)}
                  </option>
                ))}
              </Select>
            </Field>
            {mapping.columns.duration ? (
              <Field label={t("computerDives.mapping.durationUnit")} htmlFor="csv-duration-unit">
                <Select
                  id="csv-duration-unit"
                  className={controlClass}
                  value={mapping.durationUnit}
                  required
                  disabled={disabled}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (isOneOf(["", "seconds", "minutes"] as const, next))
                      dispatch({ type: "unitsChosen", units: { durationUnit: next } });
                  }}
                >
                  <option value="">{t("computerDives.mapping.chooseUnit")}</option>
                  <option value="seconds">{t("computerDives.mapping.seconds")}</option>
                  <option value="minutes">{t("computerDives.mapping.minutes")}</option>
                </Select>
              </Field>
            ) : null}
            {mapping.columns.maxDepth ? (
              <Field label={t("computerDives.mapping.depthUnit")} htmlFor="csv-depth-unit">
                <Select
                  id="csv-depth-unit"
                  className={controlClass}
                  value={mapping.depthUnit}
                  required
                  disabled={disabled}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (isOneOf(["", "m", "ft"] as const, next))
                      dispatch({ type: "unitsChosen", units: { depthUnit: next } });
                  }}
                >
                  <option value="">{t("computerDives.mapping.chooseUnit")}</option>
                  <option value="m">{t("computerDives.mapping.m")}</option>
                  <option value="ft">{t("computerDives.mapping.ft")}</option>
                </Select>
              </Field>
            ) : null}
          </div>
          {!source.valid ? (
            <p className="text-sm text-muted">{t("computerDives.mappingRequired")}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ColumnField({
  field,
  mapping,
  dispatch,
  disabled,
}: {
  field: (typeof MAPPED_FIELDS)[number];
  mapping: NonNullable<Setup["mapping"]>;
  dispatch: Setup["dispatch"];
  disabled: boolean;
}) {
  const t = useStaffTranslations();
  const headers = mapping.read.at === "read" ? mapping.read.headers : [];
  return (
    <Field
      label={t(`computerDives.mapping.${field}`)}
      htmlFor={`csv-${field}`}
      error={
        field === "date" && mapping.read.at === "refused"
          ? t("computerDives.mappingError")
          : undefined
      }
      description={
        field === "date"
          ? t("computerDives.mappingDateHint")
          : field === "utcOffset"
            ? t("computerDives.mappingOffsetHint")
            : undefined
      }
    >
      <Select
        id={`csv-${field}`}
        className={controlClass}
        disabled={disabled || !headers.length}
        required={field === "date"}
        value={mapping.columns[field] ?? ""}
        onChange={(event) => dispatch({ type: "columnMapped", field, header: event.target.value })}
      >
        <option value="">
          {field === "date" ? t("computerDives.mappingChoose") : t("computerDives.mappingNone")}
        </option>
        {headers.map((header) => (
          <option key={header} value={header}>
            {header}
          </option>
        ))}
      </Select>
    </Field>
  );
}
