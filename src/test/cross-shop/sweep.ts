import type { AppDb } from "@/db/client";
import { appDb } from "@/test/app-db";
import type { DbFunction } from "./discover";
import type { TwoShops } from "./fixture";
import { type Evidence, findShopAValues, shapeOf, stringsIn } from "./oracle";
import { argumentsFor, functionKey, type HandFill, type Perspective } from "./plan";

/**
 * **One call of one database function, judged by the oracle.**
 *
 * Every call runs inside a savepoint that is always rolled back, so a writer
 * leaves nothing behind for the next call. Before the rollback, the call's
 * result is walked for shop A's ids and markers, shop A's rows are compared
 * with the fingerprint taken when the fixture was built, and shop B's rows are
 * counted for new foreign keys that point into shop A's (a leak by insert: the
 * ids the call was handed are not excused there, since handing them over is
 * the attack).
 */

export type CallOutcome = {
  key: string;
  /** What came back: a value, nothing, or a throw (a refusal is a throw or nothing). */
  answer: "value" | "nothing" | "threw";
  error?: string;
  /** Shop A's values found in the answer. */
  evidence: Evidence[];
  /** Tables whose shop A rows the call changed. */
  changed: string[];
  /** Foreign keys on which the call left shop B a row pointing at shop A's. */
  linked: string[];
  shape: string;
};

class RolledBack extends Error {}

const CALL_TIMEOUT_MS = 10_000;

function isNothing(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (value instanceof Map || value instanceof Set) return value.size === 0;
  return false;
}

function within<T>(promise: Promise<T>, key: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${key} did not answer within ${CALL_TIMEOUT_MS}ms`)),
      CALL_TIMEOUT_MS,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function messageOf(thrown: unknown): string {
  return String(thrown instanceof Error ? thrown.message : thrown).slice(0, 160);
}

type Callable = (db: AppDb, ...args: unknown[]) => unknown;

/** Call `fn` as `perspective` inside a rolled-back savepoint and judge the answer. */
export async function sweepCall(
  db: AppDb,
  {
    fixture,
    fn,
    call,
    perspective,
    handFilled,
  }: {
    fixture: Pick<TwoShops, "a" | "fingerprint" | "changedTables" | "crossLinks" | "writeCount">;
    fn: DbFunction;
    call: Callable;
    perspective: Perspective;
    /** Arguments written by hand, for a function whose type discovery cannot read. */
    handFilled?: HandFill;
  },
): Promise<CallOutcome> {
  const key = functionKey(fn);
  const args = handFilled ? handFilled(perspective) : argumentsFor(fn, perspective);
  const excused = stringsIn(args);
  let outcome: CallOutcome = {
    key,
    answer: "nothing",
    evidence: [],
    changed: [],
    linked: [],
    shape: "",
  };
  try {
    await db.transaction(async (transaction) => {
      const tx = appDb(transaction);
      const writesBefore = await fixture.writeCount(tx);
      let value: unknown;
      let threw: unknown;
      try {
        value = await within(Promise.resolve(call(tx, ...args)), key);
      } catch (error) {
        threw = error;
      }
      let changed: string[] = [];
      let linked: string[] = [];
      try {
        if ((await fixture.writeCount(tx)) !== writesBefore) {
          changed = await fixture.changedTables(tx);
          linked = await fixture.crossLinks(tx);
        }
      } catch {
        // The call left the savepoint aborted: nothing it wrote can stand.
      }
      outcome = {
        key,
        answer: threw !== undefined ? "threw" : isNothing(value) ? "nothing" : "value",
        error: threw === undefined ? undefined : messageOf(threw),
        evidence: threw === undefined ? findShopAValues(value, fixture.fingerprint, excused) : [],
        changed,
        linked,
        shape:
          threw === undefined
            ? shapeOf(value, perspective.shop.id, fixture.fingerprint)
            : `threw ${messageOf(threw)}`,
      };
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
  return outcome;
}

/**
 * True when the outcome is a leak: shop A's data reached the caller, A's rows
 * changed, or shop B was left a row that points at one of A's.
 */
export function leaked(outcome: CallOutcome): boolean {
  return outcome.evidence.length > 0 || outcome.changed.length > 0 || outcome.linked.length > 0;
}
