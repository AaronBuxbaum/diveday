import { type SQL, sql } from "drizzle-orm";
import { type AnyPgColumn, check } from "drizzle-orm/pg-core";

export const inStoredForm = (column: AnyPgColumn): SQL => sql`${column} = lower(btrim(${column}))`;

/** The column holds an address as `toEmail` (`src/lib/people/email.ts`) writes it. */
export const emailCheck = (name: string, column: AnyPgColumn) => check(name, inStoredForm(column));

/** The same for a column that holds a phone number or an address: `toContactAddress` writes it. */
export const contactAddressCheck = (name: string, column: AnyPgColumn) =>
  check(name, sql`position('@' in ${column}) = 0 or ${inStoredForm(column)}`);
