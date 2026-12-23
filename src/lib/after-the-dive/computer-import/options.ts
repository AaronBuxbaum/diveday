import { safeComputerCsvColumn as safeCsvColumn } from "@/lib/after-the-dive/computer-csv-columns";
import { isOneOf } from "@/lib/platform/is-one-of";

import { refuse } from "./types";

/** Explicit staff choices for a generic CSV; this is not a vendor export mapping. */
export type ComputerCsvMapping = {
  columns: {
    date: string;
    time?: string;
    duration?: string;
    maxDepth?: string;
    utcOffset?: string;
    device?: string;
    sourceId?: string;
  };
  dateFormat: "iso" | "dmy" | "mdy";
  durationUnit: "seconds" | "minutes";
  depthUnit: "m" | "ft";
};
export type ComputerParseOptions = { csvMapping?: ComputerCsvMapping };

const dateFormats = ["iso", "dmy", "mdy"] as const;
const durationUnits = ["seconds", "minutes"] as const;
const depthUnits = ["m", "ft"] as const;
const optionalColumns = [
  "time",
  "duration",
  "maxDepth",
  "utcOffset",
  "device",
  "sourceId",
] as const;

function object(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key))) refuse("invalid_options");
}
/** Validate even when the selected file is not CSV; never trust client-supplied options. */
export function validateComputerParseOptions(raw: unknown): ComputerParseOptions {
  if (raw === undefined) return {};
  if (!object(raw)) refuse("invalid_options");
  keys(raw, ["csvMapping"]);
  if (!Object.hasOwn(raw, "csvMapping")) return {};
  const mapping = raw.csvMapping;
  if (!object(mapping)) refuse("invalid_options");
  keys(mapping, ["columns", "dateFormat", "durationUnit", "depthUnit"]);
  const { dateFormat, durationUnit, depthUnit } = mapping;
  if (
    !isOneOf(dateFormats, dateFormat) ||
    !isOneOf(durationUnits, durationUnit) ||
    !isOneOf(depthUnits, depthUnit) ||
    !object(mapping.columns)
  )
    refuse("invalid_options");
  keys(mapping.columns, ["date", ...optionalColumns]);
  const date = Object.hasOwn(mapping.columns, "date") ? mapping.columns.date : undefined;
  if (!safeCsvColumn(date)) refuse("invalid_options");
  const columns: ComputerCsvMapping["columns"] = { date };
  for (const name of optionalColumns) {
    if (!Object.hasOwn(mapping.columns, name)) continue;
    const value = mapping.columns[name];
    if (!safeCsvColumn(value)) refuse("invalid_options");
    columns[name] = value;
  }
  if (new Set(Object.values(columns)).size !== Object.keys(columns).length)
    refuse("invalid_options");
  return { csvMapping: { columns, dateFormat, durationUnit, depthUnit } };
}
