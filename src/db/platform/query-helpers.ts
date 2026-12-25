import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { PgAsyncTransaction } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { isRecord } from "@/lib/platform/unknown-value";

// The query helpers every db module reaches for. They live apart from
// `client.ts` so that importing them does not import the module that opens,
// migrates and seeds the database: `client.ts` reaches the whole seed graph
// through `./dev-bootstrap`, and a db module that took `queryAll` from it put
// itself, and `client.ts`, in one import cycle (`scripts/check-import-cycles.mjs`).

/**
 * Run several independent queries, concurrently only where that is real.
 *
 * A `DbExecutor` is either the pool — where two queries genuinely run at once,
 * on two connections — or a transaction, which is **one checked-out client**.
 * Handing that client concurrent queries buys nothing: `pg` queues them behind
 * each other and warns that it will stop accepting them in pg@9
 * ("Calling client.query() when the client is already executing a query is
 * deprecated"). The parallelism was never real; only the warning was.
 *
 * So a reader shared between a page render and a transaction cannot simply
 * choose. `src/db/trips/trips-schedule.ts` met this first and went
 * sequential, which was right there because it only ever runs in a transaction.
 * `listTripsReadiness` is the other shape: the roster, the manifest and Today call it on the pool,
 * where the fan-out is worth having, and `checkInBooking` calls it inside its transaction, where it
 * is the warning seen in production. This lets one reader be correct in both.
 */
export async function queryAll<T extends readonly unknown[] | []>(
  db: DbExecutor,
  queries: { [K in keyof T]: () => Promise<T[K]> },
): Promise<T>;
// no-shop-ok: machinery that holds no shop's data
export async function queryAll(
  db: DbExecutor,
  queries: readonly (() => Promise<unknown>)[],
): Promise<unknown[]> {
  if (!isTransactionExecutor(db)) return Promise.all(queries.map((run) => run()));
  const results: unknown[] = [];
  for (const run of queries) results.push(await run());
  return results;
}

export function unshownOrder<const Keys extends readonly (AnyColumn | SQL | SQL.Aliased)[]>(
  ...keys: Keys
): Keys {
  return keys;
}

/** `inArray` through one bound array, so a list of any length stays under the 65,535-parameter limit. */
export function inLongList(column: AnyColumn, values: readonly string[]): SQL {
  return sql`${column} = any(${sql.param([...values])}::${sql.raw(column.getSQLType())}[])`;
}

/** A read a loop repeats on purpose: the last turn's write, lock, claim, send or cursor decides what this turn sees. */
export function freshEachTurn<T>(read: T): T {
  return read;
}

/** Bound independent pool reads without queuing concurrent work on a pinned transaction. */
// no-shop-ok: machinery that holds no shop's data
export async function queryBatches<T>(
  db: DbExecutor,
  queries: readonly (() => Promise<T>)[],
  concurrency = 4,
): Promise<T[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new RangeError("query concurrency must be a positive integer");
  const width = isTransactionExecutor(db) ? 1 : concurrency;
  const results: T[] = [];
  for (let offset = 0; offset < queries.length; offset += width) {
    results.push(...(await Promise.all(queries.slice(offset, offset + width).map((run) => run()))));
  }
  return results;
}

/**
 * Whether this executor is a transaction — one pinned connection — rather than
 * the pool. Both drivers' transaction classes (`NodePgTransaction` in
 * production, `PgliteTransaction` in tests) extend drizzle's `PgAsyncTransaction`,
 * so the one check covers both.
 */
// no-shop-ok: machinery that holds no shop's data
export function isTransactionExecutor(db: DbExecutor): boolean {
  return db instanceof PgAsyncTransaction;
}

/**
 * Every error in a thrown value's `.cause` chain, outermost first.
 *
 * A driver error never arrives bare: drizzle-orm wraps it in its own
 * `DrizzleQueryError`, whose top level carries **neither** `code` nor
 * `constraint` — both sit on the `pg`/PGlite error nested under `.cause`. Every
 * reader below walks the chain for that reason, and the depth bound keeps a
 * self-referential `cause` from spinning.
 */
function* errorChain(error: unknown): Generator<Record<string, unknown>> {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (!isRecord(current)) return;
    yield current;
    current = current.cause;
  }
}

/**
 * Every unique index product code words an answer for; `query-helpers.test.ts` holds each to the
 * live schema.
 */
export const UNIQUE_INDEX_NAMES = [
  "bookings_trip_person_unique",
  "buddy_team_members_booking_unique",
  "capabilities_live_person_purpose_idx",
  "cards_level_shop_agency_identifier_unique",
  "cards_nitrox_shop_agency_identifier_unique",
  "cards_specialty_shop_agency_specialty_identifier_unique",
  "computer_dives_fingerprint_unique",
  "computer_import_request_unique",
  "course_elearning_codes_booking_unique",
  "course_session_progress_step_unique",
  "dive_sites_shop_name_unique",
  "gear_items_shop_label_unique",
  "imported_payment_history_shop_person_dedupe_unique",
  "interests_anytime_shop_person_unique",
  "interests_departure_person_unique",
  "people_shop_email_unique",
  "pre_departure_check_events_shop_client_event_unique",
  "pre_departure_checklist_items_shop_label_unique",
  "prior_gear_assignments_shop_dedupe_unique",
  "prior_visits_shop_person_dedupe_unique",
  "recovery_activities_pkey",
  "recovery_activity_events_pkey",
  "recovery_activity_offers_pkey",
  "recovery_activity_participants_person_unique",
  "rental_fit_profiles_shop_person_unique",
  "roll_call_events_shop_client_event_unique",
  "shop_subscriptions_stripe_customer_unique",
  "shop_subscriptions_stripe_subscription_unique",
  "shop_whatsapp_accounts_phone_number_unique",
  "shops_slug_key",
  "staff_credentials_live_identity_unique",
  "stripe_webhook_events_pkey",
  "user_accounts_email_unique",
] as const;

export type UniqueIndexName = (typeof UNIQUE_INDEX_NAMES)[number];

/**
 * True for a unique violation raised by one of the **named** indexes, so a caller can turn that
 * collision into a worded refusal, or a re-read after a lost race (CR-008), without also
 * swallowing an unrelated 23505 from another index the same write touched.
 */
export function violatesUniqueIndex(error: unknown, ...indexNames: UniqueIndexName[]): boolean {
  for (const link of errorChain(error)) {
    if (link.code === "23505" && indexNames.some((name) => name === link.constraint)) return true;
  }
  return false;
}

/**
 * True for an exclusion-constraint violation (SQLSTATE 23P01) raised by one
 * **named** constraint. The sibling of `violatesUniqueIndex` for the other
 * constraint family: the gear-reservation double-booking guard is an
 * `EXCLUDE USING gist`, whose refusal a caller turns into a worded outcome
 * rather than a 500 (ADR 20260815-minimal-gear-register).
 */
export function violatesExclusionConstraint(error: unknown, constraintName: string): boolean {
  for (const link of errorChain(error)) {
    if (link.code === "23P01" && link.constraint === constraintName) return true;
  }
  return false;
}
