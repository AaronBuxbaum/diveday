import { type SQL, sql } from "drizzle-orm";
import { type ZodType, z } from "zod";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";

const INSTANT_TEXT = /^\d{4,}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)$/;
const INTEGER_TEXT = /^-?\d+$/;
const DECIMAL_TEXT = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

function refuse(expected: string, value: unknown): never {
  throw new TypeError(`A raw SQL value is not ${expected}: the driver returned a ${typeof value}`);
}

/**
 * Decoders for `sql` expressions, given to `.mapWith()`. Drizzle hands a null straight through, so
 * an expression that can be null says so with `.mapWith(…).nullable()`.
 */
export function asInteger(value: unknown): number {
  const isText = typeof value === "string" && INTEGER_TEXT.test(value);
  const number = isText || typeof value === "bigint" ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number)
    ? number
    : refuse("a whole number", value);
}

export function asDecimal(value: unknown): number {
  const number =
    typeof value === "string" && DECIMAL_TEXT.test(value) ? Number.parseFloat(value) : value;
  return typeof number === "number" && Number.isFinite(number)
    ? number
    : refuse("a decimal number", value);
}

export function asBoolean(value: unknown): boolean {
  if (value === true || value === "t" || value === "true") return true;
  if (value === false || value === "f" || value === "false") return false;
  return refuse("a boolean", value);
}

export function asText(value: unknown): string {
  return typeof value === "string" ? value : refuse("text", value);
}

export function asInstant(value: unknown): Date {
  const instant = typeof value === "string" && INSTANT_TEXT.test(value) ? new Date(value) : value;
  return instant instanceof Date && !Number.isNaN(instant.getTime())
    ? instant
    : refuse("an instant with a time zone", value);
}

export function asCalendarDate(value: unknown): CalendarDate {
  return typeof value === "string" && isValidCalendarDate(value)
    ? value
    : refuse("a calendar date", value);
}

export function asOneOf<const Code extends string>(codes: readonly Code[]) {
  return (value: unknown): Code =>
    codes.find((code) => code === value) ?? refuse(`one of ${codes.join(", ")}`, value);
}

export function asJson<Value>(schema: ZodType<Value>) {
  return (value: unknown): Value =>
    schema.parse(typeof value === "string" ? JSON.parse(value) : value);
}

/** An instant inside a JSON value, where the database can only write it as text. */
export const jsonInstant = z.string().transform(asInstant);

export function countWhere(condition: SQL): SQL<number> {
  return sql`count(*) filter (where ${condition})`.mapWith(asInteger);
}
