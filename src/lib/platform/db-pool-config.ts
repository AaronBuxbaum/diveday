import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { log } from "./log";

/**
 * Tuning for the production `pg` Pool, overridable by `DATABASE_POOL_*` env. Every serverless
 * instance gets its own Pool, so `max` multiplies against the database's connection cap: ten on
 * Neon's PgBouncer `-pooler` host (ADR 20260718-vercel-neon-hosting), five on a direct connection.
 */
export type DbPoolConfig = {
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
};

/** A direct Postgres connection: each pooled client is one server backend. */
const DEFAULT_POOL_MAX = 5;
/** Neon's PgBouncer endpoint: client connections are cheap, server ones are its own. */
const DEFAULT_POOLER_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MILLIS = 10_000;
const DEFAULT_CONNECTION_TIMEOUT_MILLIS = 5_000;

function positiveIntFromEnv(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

/** Whether the host's first label carries `-pooler`; an unparseable string is treated as direct. */
export function isPgBouncerUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname.split(".")[0]?.endsWith("-pooler") ?? false;
  } catch {
    return false;
  }
}

export function getDbPoolConfig(env: Environment = liveEnvironment()): DbPoolConfig {
  const defaultMax = isPgBouncerUrl(env.DATABASE_URL) ? DEFAULT_POOLER_POOL_MAX : DEFAULT_POOL_MAX;
  return {
    max: positiveIntFromEnv(env.DATABASE_POOL_MAX, defaultMax),
    idleTimeoutMillis: positiveIntFromEnv(
      env.DATABASE_POOL_IDLE_TIMEOUT_MS,
      DEFAULT_IDLE_TIMEOUT_MILLIS,
    ),
    connectionTimeoutMillis: positiveIntFromEnv(
      env.DATABASE_POOL_CONNECTION_TIMEOUT_MS,
      DEFAULT_CONNECTION_TIMEOUT_MILLIS,
    ),
  };
}

/**
 * Whether a failure to open a connection is worth one more attempt (no statement was sent): class
 * 08, 57P03 and 53300, or no SQLSTATE at all (a timeout, a waking Neon compute). Never an ended pool.
 */
export function isRetryableConnectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.message.startsWith("Cannot use a pool after calling end")) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string" || !/^[0-9A-Z]{5}$/.test(code)) return true;
  return code.startsWith("08") || code === "57P03" || code === "53300";
}

type ConnectCallback = (error: Error | undefined, client?: unknown, done?: unknown) => void;

interface ConnectingPool {
  connect: (...args: never[]) => unknown;
}

/**
 * Retries a failed connection once: the first request after a lull meets a suspended Neon compute
 * (H-20261023-no-always-on-database). Only `connect` is retried, never a statement that may have run.
 */
export function retryConnectOnce(pool: ConnectingPool): void {
  const connect = pool.connect.bind(pool) as (callback?: ConnectCallback) => unknown;
  const noteRetry = (error: Error) => {
    const code = (error as { code?: unknown }).code;
    log("db_pool.connect_retried", "warn", {
      name: error.name,
      code: typeof code === "string" ? code : null,
    });
  };
  const retrying = (callback?: ConnectCallback): unknown => {
    if (callback) {
      connect((error, client, done) => {
        if (error && isRetryableConnectError(error)) {
          noteRetry(error);
          connect(callback);
          return;
        }
        callback(error, client, done);
      });
      return undefined;
    }
    return (connect() as Promise<unknown>).catch((error: unknown) => {
      if (!isRetryableConnectError(error)) throw error;
      noteRetry(error as Error);
      return connect();
    });
  };
  pool.connect = retrying as ConnectingPool["connect"];
}

interface PoolErrorEmitter {
  on(event: "error", listener: (error: Error) => void): unknown;
}

/**
 * An `"error"` listener, so an idle client Neon closes is a `warn` line rather than an uncaught
 * exception that takes the instance down. Codes only: a `pg` message can quote a statement.
 */
export function listenForPoolErrors(pool: PoolErrorEmitter): void {
  pool.on("error", (error) => {
    const code = (error as { code?: unknown }).code;
    log("db_pool.idle_client_error", "warn", {
      name: error.name,
      code: typeof code === "string" ? code : null,
    });
  });
}
