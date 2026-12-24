import type { z } from "zod";
import type { computerDiveRecord, computerGas, computerSample } from "../computer-dive-record";

export type ComputerSample = z.infer<typeof computerSample>;
export type ComputerGas = z.infer<typeof computerGas>;
export type ParsedComputerDive = z.infer<typeof computerDiveRecord> & { samples: ComputerSample[] };
export const COMPUTER_IMPORT_LIMITS = {
  fileBytes: 5 * 1024 * 1024,
  dives: 500,
  samplesPerDive: 10_000,
  samplesPerFile: 100_000,
  xmlDepth: 32,
  xmlNodes: 250_000,
  textLength: 4096,
} as const;
export type ComputerImportErrorCode =
  | "file_too_large"
  | "invalid_encoding"
  | "unsupported_format"
  | "unsupported_fit"
  | "unsafe_xml"
  | "invalid_xml"
  | "limit_exceeded"
  | "invalid_value"
  | "unknown_units"
  | "invalid_reference"
  | "no_dives"
  | "invalid_csv"
  | "invalid_options"
  | "invalid_archive"
  | "unsafe_archive"
  | "archive_limit_exceeded";
export class ComputerImportError extends Error {
  readonly code: ComputerImportErrorCode;
  constructor(code: ComputerImportErrorCode) {
    super(code);
    this.code = code;
    this.name = "ComputerImportError";
  }
}
export function refuse(code: ComputerImportErrorCode): never {
  throw new ComputerImportError(code);
}
export function finite(raw: string | undefined | null, min = 0, max = 1_000_000): number | null {
  if (raw === undefined || raw === null || raw.trim() === "") return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim())) refuse("invalid_value");
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) refuse("invalid_value");
  return n;
}
