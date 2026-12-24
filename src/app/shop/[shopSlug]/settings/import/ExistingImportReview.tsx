"use client";

import { useRouter } from "next/navigation";
import { useMessages } from "next-intl";
import { type ComponentProps, useRef, useState, useTransition } from "react";
import { callAction } from "@/components/call-action";
import { buttonClass } from "@/components/ui/button";
import { byPlace } from "@/components/ui/by-place";
import { ChoiceFieldset, controlClass, Field, FormStatus } from "@/components/ui/form";
import { Table, TBody, Td, THead, Th, Tr } from "@/components/ui/table";
import type { StaffMessageKey, StaffMessages, StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { mustExist } from "@/lib/platform/must-exist";
import { fieldOf } from "@/lib/platform/unknown-value";
import { MAX_IMPORT_BYTES, parseCsv } from "@/lib/records/import";
import { importCorrectionCsv, mapImportColumns } from "@/lib/records/import-column-mapping";
import { normalizeImportKey } from "@/lib/records/import-key";
import { type FileImportReview, reviewExistingImportAction } from "./review-actions";

const OUTCOMES = ["processed", "create", "update", "duplicate", "skip"] as const;

const ERROR_KEYS: Record<string, StaffMessageKey> = {
  invalid_mapping: "gear.import.existing.mappingRequired",
  wrong_files: "gear.import.existing.wrongFiles",
  file_empty: "gear.import.existing.fileEmpty",
  file_too_large: "gear.import.existing.fileTooLarge",
  too_many_rows: "gear.import.existing.tooManyRows",
  too_many_columns: "gear.import.existing.tooManyColumns",
  cell_too_long: "gear.import.existing.cellTooLong",
  no_name_column: "gear.import.existing.noName",
  no_gear_column: "gear.import.existing.noGear",
  no_slug_column: "gear.import.existing.noGuide",
  not_authorized: "gear.import.existing.notAuthorized",
};

const COUNT_KEYS: Record<string, StaffMessageKey> = {
  unitsCreated: "gear.import.existing.unitsCreated",
  unitsMatched: "gear.import.existing.unitsMatched",
  eventsAdded: "gear.import.existing.eventsAdded",
  eventsSkipped: "gear.import.existing.eventsSkipped",
  assignmentsAdded: "gear.import.existing.assignmentsAdded",
  assignmentsSkipped: "gear.import.existing.assignmentsSkipped",
  assignmentsUnmatched: "gear.import.existing.assignmentsUnmatched",
  rowsSkipped: "gear.import.existing.rowsSkipped",
  updated: "gear.import.existing.updated",
  created: "gear.import.existing.created",
  deleted: "gear.import.existing.deleted",
  skipped: "gear.import.existing.skipped",
  guides: "gear.import.existing.guides",
  creaturesSkipped: "gear.import.existing.creaturesSkipped",
};

type IssueCode = keyof StaffMessages["gear"]["import"]["existing"]["issues"];

function isIssueCode(messages: unknown, issue: string): issue is IssueCode {
  const issues = ["gear", "import", "existing", "issues"].reduce(fieldOf, messages);
  return typeof fieldOf(issues, issue) === "string";
}

function issueText(t: StaffTranslator, messages: unknown, issue: string) {
  return isIssueCode(messages, issue)
    ? t(`gear.import.existing.issues.${issue}`)
    : t("gear.import.existing.unknownIssue");
}

type Picked = { file: File; grid: string[][]; mapping: string[]; type: string };
type ColumnsFor = (type: string) => readonly string[];

async function readPicked(
  file: File,
  kind: "gear" | "sites",
  columnsFor: ColumnsFor,
  aliases: Record<string, string>,
) {
  const csv = await file.text();
  const grid = parseCsv(csv).filter((row) => row.some((cell) => cell.trim()));
  const type =
    kind === "gear"
      ? "gear"
      : grid[0]?.some((header) => normalizeImportKey(header) === "catalog_slug")
        ? "creatures"
        : "sites";
  const mapping = (grid[0] ?? []).map(
    (header) =>
      aliases[normalizeImportKey(header)] ??
      (columnsFor(type).includes(normalizeImportKey(header)) ? normalizeImportKey(header) : ""),
  );
  const checked = mapImportColumns(csv, mapping, columnsFor(type));
  if ("error" in checked && checked.error !== "invalid_mapping") throw new Error(checked.error);
  return { file, grid, mapping, type };
}

/** Files remain local until review. Each response belongs to one file/mapping generation. */
export function ExistingImportReview(props: ComponentProps<typeof ExistingImportVisit>) {
  return <ExistingImportVisit key={useRouter().bfcacheId} {...props} />;
}

function ExistingImportVisit({
  kind,
  columns,
  aliases = {},
}: {
  kind: "gear" | "sites";
  columns: Record<string, readonly string[]>;
  aliases?: Record<string, string>;
}) {
  const t = useStaffTranslations();
  const columnsFor = (type: string) => mustExist(columns[type], `the import columns of ${type}`);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [result, setResult] = useState<FileImportReview | null>(null);
  const [pending, startTransition] = useTransition();
  const [reading, setReading] = useState(false);
  const generation = useRef(0);
  const adoptedInput = useRef<HTMLInputElement | null>(null);
  function readFileChosenBeforeHydration(input: HTMLInputElement | null) {
    if (!input || adoptedInput.current === input) return;
    adoptedInput.current = input;
    if (input.files?.length) void selectFiles([...input.files]);
  }
  function invalidate() {
    generation.current++;
    setResult(null);
  }
  async function selectFiles(files: File[]) {
    invalidate();
    const current = generation.current;
    setPicked([]);
    setReading(true);
    try {
      if (
        files.length > (kind === "gear" ? 1 : 2) ||
        files.some((file) => file.size > MAX_IMPORT_BYTES)
      )
        throw new Error("import_selection_too_large");
      const next = await Promise.all(
        files.map((file) => readPicked(file, kind, columnsFor, aliases)),
      );
      if (current === generation.current) setPicked(next);
    } catch (error) {
      if (current === generation.current)
        setResult({ error: error instanceof Error ? error.message : "file_read_failed" });
    } finally {
      if (current === generation.current) setReading(false);
    }
  }
  function change(index: number, update: Partial<Picked>) {
    invalidate();
    setPicked((old) => old.map((file, at) => (at === index ? { ...file, ...update } : file)));
  }
  function run(commit: boolean) {
    const current = generation.current;
    const form = new FormData();
    form.set("kind", kind);
    form.set("mappings", JSON.stringify(picked.map((file) => file.mapping)));
    form.set("types", JSON.stringify(picked.map((file) => file.type)));
    for (const file of picked) form.append("file", file.file);
    startTransition(async () => {
      const call = await callAction(() => reviewExistingImportAction(form, commit));
      const response: FileImportReview = call.ok ? call.value : { error: "request_failed" };
      if (current === generation.current) setResult(response);
    });
  }
  const valid = everyColumnMapped(picked, columnsFor);
  return (
    <div className="mt-5 space-y-5">
      <p className="text-sm text-muted">
        {t(kind === "gear" ? "gear.import.existing.gearSafety" : "gear.import.existing.siteSafety")}
      </p>
      <label
        className={buttonClass({
          variant: "secondary",
          className: "cursor-pointer has-[:focus-visible]:focus-ring",
        })}
      >
        {picked.length ? t("gear.import.existing.chooseAnother") : t("gear.import.existing.choose")}
        <input
          ref={readFileChosenBeforeHydration}
          type="file"
          accept=".csv,text/csv"
          multiple={kind === "sites"}
          className="sr-only"
          onChange={(event) => {
            void selectFiles([...(event.target.files ?? [])]);
          }}
        />
      </label>
      {picked.length && !valid ? (
        <p className="text-sm text-muted">{t("gear.import.existing.mappingRequired")}</p>
      ) : null}
      {reading ? <p className="text-sm text-muted">{t("words.busy.importing")}</p> : null}
      {byPlace(picked, (file, index) => (
        <PickedFileReview
          file={file}
          rows={result?.rows?.[index]}
          choosesType={kind === "sites"}
          columnsFor={columnsFor}
          onChange={(update) => change(index, update)}
          t={t}
        />
      ))}
      {result?.error ? (
        <FormStatus>{t(ERROR_KEYS[result.error] ?? "gear.import.existing.failed")}</FormStatus>
      ) : null}
      {result?.completed ? (
        <ImportCounts counts={result.counts ?? {}} />
      ) : (
        <ReviewActions
          kind={kind}
          result={result}
          valid={valid}
          pending={pending}
          reading={reading}
          run={run}
        />
      )}
    </div>
  );
}

function PickedFileReview({
  file,
  rows,
  choosesType,
  columnsFor,
  onChange,
  t,
}: {
  file: Picked;
  rows: NonNullable<FileImportReview["rows"]>[number] | undefined;
  choosesType: boolean;
  columnsFor: ColumnsFor;
  onChange: (update: Partial<Picked>) => void;
  t: StaffTranslator;
}) {
  return (
    <section className="min-w-0 space-y-4">
      <h3 className="break-words font-medium">{file.file.name}</h3>
      {choosesType ? (
        <Field label={t("gear.import.existing.fileType")}>
          <select
            className={controlClass}
            value={file.type}
            onChange={(event) => {
              const type = event.target.value;
              onChange({
                type,
                mapping: (file.grid[0] ?? []).map((header) =>
                  columnsFor(type).includes(normalizeImportKey(header))
                    ? normalizeImportKey(header)
                    : "",
                ),
              });
            }}
          >
            <option value="sites">{t("gear.import.existing.sites")}</option>
            <option value="creatures">{t("gear.import.existing.creatures")}</option>
          </select>
        </Field>
      ) : null}
      <ChoiceFieldset
        legend={t("gear.import.existing.mapping")}
        className="grid gap-3 sm:grid-cols-2"
      >
        {byPlace(file.grid[0] ?? [], (header, column) => (
          <Field label={`${column + 1}. ${header}`}>
            <select
              className={controlClass}
              value={file.mapping[column] ?? ""}
              onChange={(event) => {
                const mapping = [...file.mapping];
                mapping[column] = event.target.value;
                onChange({ mapping });
              }}
            >
              <option value="">{t("gear.import.existing.unmapped")}</option>
              {columnsFor(file.type).map((field) => (
                <option key={field} value={field}>
                  {field}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </ChoiceFieldset>
      <p className="text-sm text-muted">
        {t("gear.import.existing.preview")} · {Math.min(60, Math.max(0, file.grid.length - 1))} /{" "}
        {Math.max(0, file.grid.length - 1)}
      </p>
      {rows ? (
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted">
          {OUTCOMES.map((outcome) => {
            const count = rows.filter((row) => row.outcome === outcome).length;
            return count ? (
              <li key={outcome}>
                {t(`gear.import.existing.${outcome}`)}: {count}
              </li>
            ) : null;
          })}
        </ul>
      ) : null}
      <PreviewTable file={file} rows={rows} t={t} />
      {rows?.some(needsAttention) ? (
        <a
          className={buttonClass({ variant: "secondary" })}
          download={t("gear.import.existing.correctionFilename")}
          href={`data:text/csv;charset=utf-8,${encodeURIComponent(
            importCorrectionCsv(file.grid, rows.filter(needsAttention)),
          )}`}
        >
          {t("gear.import.existing.correction")}
        </a>
      ) : null}
    </section>
  );
}

function needsAttention(row: { issues: string[] }) {
  return row.issues.length > 0;
}

function ImportCounts({ counts }: { counts: NonNullable<FileImportReview["counts"]> }) {
  const t = useStaffTranslations();
  return (
    <div className="space-y-2">
      <p className="font-medium">{t("gear.import.existing.result")}</p>
      <dl className="grid gap-2 sm:grid-cols-2">
        {Object.entries(counts).map(([key, value]) => (
          <div key={key} className="flex justify-between gap-3">
            <dt>{COUNT_KEYS[key] ? t(COUNT_KEYS[key]) : key}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ReviewActions({
  kind,
  result,
  valid,
  pending,
  reading,
  run,
}: {
  kind: "gear" | "sites";
  result: FileImportReview | null;
  valid: boolean;
  pending: boolean;
  reading: boolean;
  run: (commit: boolean) => void;
}) {
  const t = useStaffTranslations();
  return (
    <div className="flex flex-wrap gap-3">
      <button
        type="button"
        className={buttonClass({ variant: "secondary" })}
        disabled={!valid || pending || reading}
        onClick={() => run(false)}
      >
        {pending ? t("words.busy.importing") : t("gear.import.existing.review")}
      </button>
      {result?.rows && !result.error ? (
        <button
          type="button"
          className={buttonClass({})}
          disabled={pending || !valid}
          onClick={() => run(true)}
        >
          {pending
            ? t("words.busy.importing")
            : `${t("gear.import.existing.submit")} (${result.rows.reduce((sum, rows) => sum + rows.filter((row) => row.outcome !== "skip" && (kind === "gear" || row.outcome !== "duplicate")).length, 0)})`}
        </button>
      ) : null}
    </div>
  );
}

function everyColumnMapped(picked: readonly Picked[], columnsFor: ColumnsFor): boolean {
  return (
    picked.length > 0 &&
    picked.every(
      (file) =>
        !(
          "error" in
          mapImportColumns(
            file.grid
              .map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","))
              .join("\r\n"),
            file.mapping,
            columnsFor(file.type),
          )
        ),
    )
  );
}

function PreviewTable({
  file,
  rows,
  t,
}: {
  file: Picked;
  rows: NonNullable<FileImportReview["rows"]>[number] | undefined;
  t: StaffTranslator;
}) {
  const messages = useMessages();
  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard scrolling for a wide CSV table.
      tabIndex={0}
      aria-label={`${t("gear.import.existing.preview")}: ${file.file.name}`}
      className="overflow-x-auto focus-visible:focus-ring"
    >
      <Table minWidth="40rem">
        <THead>
          <Th>{t("gear.import.existing.row")}</Th>
          <Th>{t("gear.import.existing.outcome")}</Th>
          {byPlace(file.grid[0] ?? [], (header) => (
            <Th>{header}</Th>
          ))}
        </THead>
        <TBody>
          {byPlace(file.grid.slice(1, 61), (row, at) => {
            const outcome = rows?.find((entry) => entry.rowNumber === at + 2);
            return (
              <Tr>
                <Td>{at + 2}</Td>
                <Td>
                  {outcome
                    ? t(`gear.import.existing.${outcome.outcome}`)
                    : t("gear.import.existing.stale")}
                  {outcome?.issues.length ? (
                    <p className="break-words text-xs text-muted">
                      {outcome.issues.map((issue) => issueText(t, messages, issue)).join(" ")}
                    </p>
                  ) : null}
                </Td>
                {byPlace(file.grid[0] ?? [], (_, column) => (
                  <Td>
                    <span className="break-words">{row[column] ?? ""}</span>
                  </Td>
                ))}
              </Tr>
            );
          })}
        </TBody>
      </Table>
    </section>
  );
}
