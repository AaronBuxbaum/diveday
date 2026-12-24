import { unguardFormula } from "@/lib/platform/csv-formula";
import { partitionImportRows } from "@/lib/records/import-identity";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { parseCsv, widestRow } from "./csv";
import {
  type ImportField,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_CELL_LENGTH,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
} from "./fields";
import { type ImportAssist, type ManualImportMapping, mapImportHeaders } from "./mapping";
import { prepareRow } from "./row";
import type { PreparedImport, PreparedRow } from "./types";

type ContactImportOptions = {
  today: CalendarDate;
  assist?: ImportAssist;
  manual?: ManualImportMapping;
};

/** Why a parsed file is too wide, too long or holds too long a cell to read, or null. */
function gridRefusal(grid: string[][]): PreparedImport["fatal"] {
  const bodyRowCount = grid.length - 1;
  if (widestRow(grid) > MAX_IMPORT_COLUMNS) {
    return {
      code: "too_many_columns",
      params: { count: widestRow(grid), limit: MAX_IMPORT_COLUMNS },
    };
  }
  if (bodyRowCount > MAX_IMPORT_ROWS) {
    return {
      code: "too_many_rows",
      params: { count: bodyRowCount, limit: MAX_IMPORT_ROWS },
    };
  }
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r];
    if (row?.some((cell) => cell.length > MAX_IMPORT_CELL_LENGTH)) {
      return r === 0
        ? { code: "cell_too_long_header", params: { limit: MAX_IMPORT_CELL_LENGTH } }
        : { code: "cell_too_long_row", params: { row: r, limit: MAX_IMPORT_CELL_LENGTH } };
    }
  }
  return null;
}

export function prepareContactImport(
  text: string,
  /**
   * `today` is the shop's calendar day, read from the clock in the shop's
   * timezone by the caller: a booking dated after it has not sailed, so it is
   * never filed as a visit. `assist` is a Claude assist's mapping for the
   * headers no alias claims (see {@link ImportAssist}).
   */
  { today, assist, manual }: ContactImportOptions,
): PreparedImport {
  const empty: PreparedImport = {
    mapping: [],
    unmappedColumns: [],
    ignoredMedicalColumns: [],
    rows: [],
    totals: {
      total: 0,
      importable: 0,
      merged: 0,
      skipped: 0,
      withCard: 0,
      withSpecialty: 0,
      withNitrox: 0,
      withWaiver: 0,
      withVisit: 0,
      bookingsAfterToday: 0,
      withPaymentHistory: 0,
      withNotes: 0,
    },
    fatal: null,
  };
  const byteLength = new TextEncoder().encode(text).length;
  if (byteLength > MAX_IMPORT_BYTES) {
    const limitMb = (MAX_IMPORT_BYTES / (1024 * 1024)).toFixed(0);
    return { ...empty, fatal: { code: "file_too_large", params: { limitMb } } };
  }
  const grid = parseCsv(text).filter((row) => row.some((cell) => cell.trim() !== ""));
  const [headers] = grid;
  if (!headers) return { ...empty, fatal: { code: "file_empty" } };

  const bodyRows = grid.slice(1);
  const tooBig = gridRefusal(grid);
  if (tooBig) return { ...empty, fatal: tooBig };

  const { mapping, unmappedColumns, ignoredMedicalColumns, assistedCards, manuallyMapped } =
    mapImportHeaders(headers, assist, manual);

  const indexOf = (field: ImportField) =>
    mapping.find((entry) => entry.field === field)?.columnIndex ?? -1;
  const at = (cells: string[], field: ImportField): string | undefined => {
    const index = indexOf(field);
    if (index < 0) return undefined;
    const cell = cells[index];
    // `parseCsv` made every carriage return a line feed, and an export guards a cell opening on
    // one as `'\r`: put it back so the guard is still recognised.
    return cell === undefined ? undefined : unguardFormula(cell.replace(/^'\n/, "'\r"));
  };

  const hasIdentity =
    indexOf("full_name") >= 0 || indexOf("first_name") >= 0 || indexOf("last_name") >= 0;
  if (!hasIdentity) {
    return {
      ...empty,
      mapping,
      unmappedColumns,
      ignoredMedicalColumns,
      fatal: { code: "no_name_column" },
    };
  }

  // email → the row number that brought that diver in, so a later row carrying
  // the same email can say which row it merges into.
  const seenEmails = new Map<string, number>();
  const rows: PreparedRow[] = bodyRows.map((cells, bodyIndex) =>
    prepareRow((field) => at(cells, field), {
      rowNumber: bodyIndex + 1,
      today,
      assist,
      assistedCards,
      manuallyMapped,
      nitroxNumberMapped: indexOf("nitrox_certification_number") >= 0,
      seenEmails,
    }),
  );
  const { importable, merged } = partitionImportRows(rows);
  // Evidence counts span both, because a merge row's whole purpose is its cards.
  const written = [...importable, ...merged];
  return {
    mapping,
    unmappedColumns,
    ignoredMedicalColumns,
    rows,
    totals: {
      total: rows.length,
      importable: importable.length,
      merged: merged.length,
      skipped: rows.length - importable.length - merged.length,
      withCard: written.filter((row) => row.cert).length,
      withSpecialty: written.reduce((sum, row) => sum + row.specialties.length, 0),
      withNitrox: written.filter((row) => row.nitrox).length,
      withWaiver: written.filter((row) => row.waiver).length,
      withVisit: written.filter((row) => row.visit).length,
      bookingsAfterToday: written.filter((row) => row.bookingAfterToday).length,
      withPaymentHistory: written.filter((row) => row.paymentHistory).length,
      withNotes: written.filter((row) => Boolean(row.notes)).length,
    },
    fatal: null,
  };
}
