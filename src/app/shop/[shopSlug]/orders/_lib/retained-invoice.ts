import { MAX_LINE_ITEMS_PER_ORDER } from "@/lib/money/order-limits";
import { keysOf } from "@/lib/platform/typed-record";
import { isRecord } from "@/lib/platform/unknown-value";
import { isUuid } from "@/lib/platform/uuid";
import { MINUTE_MS } from "@/lib/time/clock";
import {
  INVOICE_ROW_FIELDS,
  type InvoiceRow,
  invoiceAttemptFromForm,
  invoiceTargetFromKey,
  orderRowsFromForm,
} from "./order-form";

export const INVOICE_FORM = "new-order";
const RETAINED_FOR_MS = 10 * MINUTE_MS;
const MAX_STORED_LENGTH = 16_000;

// This finite invoice-only list includes billing location, never payment credentials.
const FIELD_LIMITS = {
  personId: 36,
  bookingId: 36,
  description: 200,
  customerAddressLine1: 200,
  customerAddressLine2: 200,
  customerAddressCity: 100,
  customerAddressRegion: 100,
  customerAddressPostalCode: 30,
  customerAddressCountry: 2,
} as const;
const ROW_LIMITS: Record<keyof InvoiceRow, number> = {
  kind: 40,
  description: 200,
  quantity: 32,
  unitAmount: 32,
};
export type RetainedInvoice = {
  at: number;
  attempt: string;
  target: string;
  rows: InvoiceRow[];
  fields: Record<string, string>;
};

/** Capture display state only; every value still passes the action and domain gates. */
export function retainInvoice(form: FormData, at: number): string | null {
  const rows = orderRowsFromForm(form);
  const attempt = invoiceAttemptFromForm(form);
  const target = form.get("invoiceTarget");
  if (!rows || !attempt || !invoiceTargetFromKey(target)) return null;
  const fields: Record<string, string> = {};
  for (const [name, max] of Object.entries(FIELD_LIMITS)) {
    const value = form.get(name);
    if (typeof value === "string" && value.length <= max) fields[name] = value;
  }
  const raw = JSON.stringify({ at, attempt, target, rows, fields });
  return readRetainedInvoice(raw, at) ? raw : null;
}

function isInvoiceRow(row: unknown): row is InvoiceRow {
  if (!isRecord(row) || Array.isArray(row)) return false;
  if (Object.keys(row).length !== INVOICE_ROW_FIELDS.length) return false;
  return INVOICE_ROW_FIELDS.every((field) => {
    const text = row[field];
    return typeof text === "string" && text.length <= ROW_LIMITS[field];
  });
}

/** Reject stale, oversized and fabricated storage; it never supplies authority. */
export function readRetainedInvoice(raw: string | null, at: number): RetainedInvoice | null {
  if (!raw || raw.length > MAX_STORED_LENGTH) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || Array.isArray(value)) return null;
    const { at: storedAt, attempt, target, rows } = value;
    if (typeof storedAt !== "number" || storedAt > at || at - storedAt > RETAINED_FOR_MS)
      return null;
    if (
      typeof attempt !== "string" ||
      !isUuid(attempt) ||
      typeof target !== "string" ||
      !invoiceTargetFromKey(target)
    )
      return null;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_LINE_ITEMS_PER_ORDER)
      return null;
    if (!rows.every(isInvoiceRow)) return null;
    if (!isRecord(value.fields) || Array.isArray(value.fields)) return null;
    const fields: Record<string, string> = {};
    for (const [name, text] of Object.entries(value.fields)) {
      const field = keysOf(FIELD_LIMITS).find((known) => known === name);
      if (!field || typeof text !== "string" || text.length > FIELD_LIMITS[field]) return null;
      fields[field] = text;
    }
    return { at: storedAt, attempt, target, rows, fields };
  } catch {
    return null;
  }
}
