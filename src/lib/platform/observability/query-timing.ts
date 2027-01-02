import { AsyncLocalStorage } from "node:async_hooks";
import { cache } from "react";
import { log } from "@/lib/platform/log";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import { isCallable } from "@/lib/platform/unknown-value";

/**
 * Count statements through Drizzle's logger and time them at the driver.
 * Explicit async scopes take precedence over React render-pass stats; counts
 * outside both scopes are discarded. `ms` runs from the first stats record to response completion. `db_ms` sums
 * driver query times, so parallel statements can exceed `ms`.
 * Use `performance.now()` because the app clock can be frozen. Server-only;
 * see `docs/engineering/cloudwatch-observability-runbook.md` for interpretation.
 */
export type QueryStats = {
  queries: number;
  dbMs: number;
  startedAt: number;
  route: string | null;
  armed: boolean;
  inFlightStatements?: Map<number, number>;
  statementSequence?: number;
};

function freshStats(): QueryStats {
  return {
    queries: 0,
    dbMs: 0,
    startedAt: performance.now(),
    route: null,
    armed: false,
  };
}

const explicitScope = new AsyncLocalStorage<QueryStats>();

const renderPassStats = cache(freshStats);

function currentQueryStats(): QueryStats {
  return explicitScope.getStore() ?? renderPassStats();
}

export const queryTimingLogger = {
  logQuery(): void {
    currentQueryStats().queries += 1;
  },
};

/**
 * Time one statement into the scope that sent it. The scope is read when the
 * statement is handed over, in the caller's own async context, never when the
 * driver answers, so a pooled connection's callbacks cannot move the time to
 * another request.
 */
export function timeStatement<T>(send: () => Promise<T>): Promise<T> {
  const stats = currentQueryStats();
  const sentAt = performance.now();
  const inFlightStatements = stats.inFlightStatements;
  let statementId: number | null = null;
  if (inFlightStatements) {
    stats.statementSequence = (stats.statementSequence ?? 0) + 1;
    statementId = stats.statementSequence;
    inFlightStatements.set(statementId, sentAt);
  }
  const finish = () => {
    if (statementId !== null) inFlightStatements?.delete(statementId);
    stats.dbMs += performance.now() - sentAt;
  };
  try {
    return send().finally(finish);
  } catch (error) {
    finish();
    throw error;
  }
}

function isDriverQuery(member: unknown): member is (...args: unknown[]) => Promise<unknown> {
  return typeof member === "function";
}

/**
 * The driver with every statement timed, through `query()`, PGlite's `transaction` and the pool's
 * `connect()`. Keeps the driver's prototype for Drizzle's pool check.
 */
export function withStatementTiming<Client extends object>(
  client: Client,
  options: { serialize?: boolean } = {},
): Client {
  // One connection runs one statement at a time; queuing here avoids pg's deprecation warning.
  let tail: Promise<unknown> = Promise.resolve();
  const queued = (send: () => Promise<unknown>): Promise<unknown> => {
    const run = tail.then(send, send);
    tail = run.catch(() => undefined);
    return run;
  };
  return new Proxy(client, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (!isCallable(value)) return value;
      if (property === "query" && isDriverQuery(value)) {
        return (...args: unknown[]) => {
          const send = (): Promise<unknown> => Reflect.apply(value, target, args);
          const chainable = options.serialize && typeof args[args.length - 1] !== "function";
          return timeStatement(chainable ? () => queued(send) : send);
        };
      }
      if (property === "transaction") {
        return (callback: (tx: object) => unknown, ...rest: unknown[]) =>
          Reflect.apply(value, target, [
            (tx: object) => callback(withStatementTiming(tx, options)),
            ...rest,
          ]);
      }
      if (property === "connect") {
        return (...args: unknown[]) => {
          const connected: unknown = Reflect.apply(value, target, args);
          return connected instanceof Promise
            ? connected.then((connection: object) =>
                withStatementTiming(connection, { serialize: true }),
              )
            : connected;
        };
      }
      return value.bind(target);
    },
  });
}

/** Runs `work` in its own scope and returns its cost; for tests and the measurement harness. */
export async function withQueryStats<T>(
  work: () => Promise<T>,
): Promise<{ result: T; stats: QueryStats }> {
  const stats = freshStats();
  const result = await explicitScope.run(stats, work);
  return { result, stats };
}

/**
 * Add bounded server-side timing evidence to an API handler in E2E only.
 * The event-loop probe and query scope do not observe request data; the log
 * contains only a fixed route label and numeric timings/counts.
 */
export async function withE2EApiTiming<T>(route: string, work: () => Promise<T>): Promise<T> {
  if (!runtimeMode().e2eHarness) return work();

  const stats = freshStats();
  stats.inFlightStatements = new Map();
  stats.statementSequence = 0;
  let previousTick = performance.now();
  let maxEventLoopLagMs = 0;
  const probe = setInterval(() => {
    const now = performance.now();
    maxEventLoopLagMs = Math.max(maxEventLoopLagMs, now - previousTick - 20);
    previousTick = now;
  }, 20);
  probe.unref();
  const startedAt = performance.now();
  let snapshots = 0;
  const report = () => {
    let oldestStartedAt = Number.POSITIVE_INFINITY;
    const inFlightStatements = stats.inFlightStatements;
    for (const sentAt of inFlightStatements?.values() ?? []) {
      oldestStartedAt = Math.min(oldestStartedAt, sentAt);
    }
    try {
      log("test.api_request_timing", "info", {
        route,
        ms: Math.round(performance.now() - startedAt),
        db_ms: Math.round(stats.dbMs),
        queries: stats.queries,
        in_flight_statements: inFlightStatements?.size ?? 0,
        oldest_statement_age_ms: inFlightStatements?.size
          ? Math.round(performance.now() - oldestStartedAt)
          : 0,
        event_loop_lag_ms: Math.max(0, Math.round(maxEventLoopLagMs)),
        snapshot: snapshots,
      });
    } catch {
      // Test diagnostics must never alter a route's response or rejection.
    }
  };
  const watchdog = setInterval(() => {
    snapshots += 1;
    if (snapshots >= 5) clearInterval(probe);
    report();
    if (snapshots >= 5) clearInterval(watchdog);
  }, 5_000);
  watchdog.unref();

  try {
    return await explicitScope.run(stats, work);
  } finally {
    clearInterval(probe);
    clearInterval(watchdog);
    if (performance.now() - startedAt >= 500) {
      snapshots += 1;
      report();
    }
  }
}

export const QUERY_TIMING_EVENT = "render.db_queries";

export type AfterResponse = (task: () => void) => void;

/**
 * Names the pass's route and, the first time, schedules one {@link QUERY_TIMING_EVENT} line after
 * the response. A `fallback` never overwrites the page's own name. A throwing `schedule` (no
 * request scope) is ignored.
 */
export function reportRenderQueries(
  route: string,
  schedule: AfterResponse,
  { fallback = false }: { fallback?: boolean } = {},
): void {
  const stats = currentQueryStats();
  // Outside every scope the statements land elsewhere, so this line would say zero.
  if (stats !== currentQueryStats()) return;
  if (!fallback || stats.route === null) stats.route = route;
  if (stats.armed) return;
  stats.armed = true;
  try {
    schedule(() => {
      log(QUERY_TIMING_EVENT, "info", {
        route: stats.route,
        queries: stats.queries,
        db_ms: Math.round(stats.dbMs),
        ms: Math.round(performance.now() - stats.startedAt),
      });
    });
  } catch {
    stats.armed = false;
  }
}
