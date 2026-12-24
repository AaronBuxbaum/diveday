import { type SQL, sql } from "drizzle-orm";
import { type AnyPgColumn, check } from "drizzle-orm/pg-core";

const inStoredForm = (column: AnyPgColumn): SQL => sql`${column} = lower(btrim(${column}))`;

export const emailCheck = (name: string, column: AnyPgColumn) => check(name, inStoredForm(column));

export const contactAddressCheck = (name: string, column: AnyPgColumn) =>
  check(name, sql`position('@' in ${column}) = 0 or ${inStoredForm(column)}`);
