import type { ComputerCsvMapping } from "@/lib/after-the-dive/computer-import";

export const MAPPED_FIELDS = [
  "date",
  "time",
  "duration",
  "maxDepth",
  "utcOffset",
  "device",
  "sourceId",
] as const;
export type MappedField = (typeof MAPPED_FIELDS)[number];
type Columns = Partial<Record<MappedField, string>>;

type Units = {
  dateFormat: ComputerCsvMapping["dateFormat"] | "";
  durationUnit: ComputerCsvMapping["durationUnit"] | "";
  depthUnit: ComputerCsvMapping["depthUnit"] | "";
};

/** The column names of the file being mapped, or why there are none yet. */
type HeaderRead =
  | { at: "no_file" }
  | { at: "reading"; file: File }
  | { at: "refused" }
  | { at: "read"; headers: string[] };

export type CsvMappingDraft = Units & { read: HeaderRead; columns: Columns };

/** The chosen files, and the mapping being written for them when the desk asked for one. */
export type LogbookFiles = { files: File[]; mapping: CsvMappingDraft | null };

export type LogbookFilesEvent =
  | { type: "chosen"; files: File[] }
  | { type: "mappingToggled"; on: boolean }
  | { type: "headersRead"; file: File; headers: string[] }
  | { type: "headersRefused"; file: File }
  | { type: "columnMapped"; field: MappedField; header: string }
  | { type: "unitsChosen"; units: Partial<Units> }
  | { type: "cleared" };

export const NO_FILES: LogbookFiles = { files: [], mapping: null };
export const MAX_MAPPED_BYTES = 2 * 1024 * 1024;

function blankMapping(files: File[]): CsvMappingDraft {
  const file = files.find((entry) => /\.csv$/i.test(entry.name)) ?? files[0];
  const read: HeaderRead = !file
    ? { at: "no_file" }
    : file.size > MAX_MAPPED_BYTES
      ? { at: "refused" }
      : { at: "reading", file };
  return { read, columns: {}, dateFormat: "", durationUnit: "", depthUnit: "" };
}

export function logbookFilesReducer(state: LogbookFiles, event: LogbookFilesEvent): LogbookFiles {
  const { files, mapping } = state;
  switch (event.type) {
    case "chosen":
      return { files: event.files, mapping: mapping && blankMapping(event.files) };
    case "mappingToggled":
      return { files, mapping: event.on ? blankMapping(files) : null };
    case "cleared":
      return NO_FILES;
    case "headersRead":
    case "headersRefused": {
      if (mapping?.read.at !== "reading" || mapping.read.file !== event.file) return state;
      const read: HeaderRead =
        event.type === "headersRead" ? { at: "read", headers: event.headers } : { at: "refused" };
      return { files, mapping: { ...mapping, read } };
    }
    case "columnMapped": {
      if (!mapping) return state;
      const { [event.field]: _replaced, ...others } = mapping.columns;
      const columns = event.header ? { ...others, [event.field]: event.header } : others;
      return { files, mapping: { ...mapping, columns } };
    }
    case "unitsChosen":
      return mapping ? { files, mapping: { ...mapping, ...event.units } } : state;
  }
}

/** The mapping the server is sent, once every column it names has what it needs. */
export function finishedMapping(draft: CsvMappingDraft): ComputerCsvMapping | null {
  const { read, columns, dateFormat, durationUnit, depthUnit } = draft;
  const { date } = columns;
  if (read.at !== "read" || !date || !dateFormat) return null;
  if ((columns.duration && !durationUnit) || (columns.maxDepth && !depthUnit)) return null;
  const mapped = Object.values(columns);
  if (new Set(mapped).size !== mapped.length) return null;
  if (!mapped.every((header) => read.headers.includes(header))) return null;
  return {
    columns: { ...columns, date },
    dateFormat,
    durationUnit: durationUnit || "seconds",
    depthUnit: depthUnit || "m",
  };
}
