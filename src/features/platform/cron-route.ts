import { requireCronSecret } from "@/features/platform/cron-auth";
import { flushLogs } from "@/features/platform/log-shipping";
import { noteCronOk } from "@/features/platform/platform-health";
import { sentry } from "@/features/platform/sentry-server";
import { liveEnvironment, type ReadableEnvKey, readEnv } from "@/lib/platform/env";
import { errorClassToken, errorCodeToken } from "@/lib/platform/error-token";
import { log, type ScanCompleteEvent } from "@/lib/platform/log";
import { fieldOf } from "@/lib/platform/unknown-value";
import { nowDate } from "@/lib/time/clock";

export type CronSignals = {
  readonly complete: ScanCompleteEvent | null;
  readonly failed: string;
  readonly sentryScan: string;
  readonly unavailable: string;
};

type CronPass<Summary, Prepared> =
  | { prepare?: undefined; run: (request: Request) => Promise<Summary> }
  | {
      prepare: (request: Request) => Prepared | Response | Promise<Prepared | Response>;
      run: (request: Request, prepared: Prepared) => Promise<Summary>;
    };

/**
 * A scheduled route is a name, a schedule and a body; this is the shared frame. Contracts:
 * - The gate runs first (`requireCronSecret`): a refused probe reaches no check-in, database or provider. `prepare` is next: a `Response` from it is the answer, with no check-in.
 * - `cron_<id>.scan_failed`, or the code `signals.failed` names, is a CloudWatch alarm contract; `infra/lib/observability.test.ts` reads it from the `cronRoute({ id })` call.
 * - A thrown pass reaches Sentry whole; its log line carries only class and driver code.
 * `maxDuration` is not an option: Next reads it statically from the route file's own export.
 */
export type CronRouteOptions<
  Summary extends object = object,
  Id extends string = string,
  Prepared = undefined,
> = {
  id: Id;
  /** config/crons.json; Sentry decides a missed check-in from it. */
  crontab: string;
  checkinMargin?: number;
  /** Above `maxDuration`. */
  maxRuntime?: number;
  /** A monitor that predates the shape keeps its identity. */
  monitorSlug?: string;
  /** False answers `unhealthyStatus` and checks in as error, for routes whose isolated scans can fail. Omitted, ok. */
  healthy?: (summary: Summary) => boolean;
  unhealthyStatus?: 200 | 500;
  signals?: CronSignals;
} & CronPass<Summary, Prepared> &
  SlugEnvOption<Id>;

type Snake<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Head}_${Snake<Tail>}`
  : S;

type DerivedSlugEnv<Id extends string> = `SENTRY_${Uppercase<Snake<Id>>}_CRON_MONITOR_SLUG`;

type SlugEnvOption<Id extends string> =
  DerivedSlugEnv<Id> extends ReadableEnvKey
    ? { slugEnv?: ReadableEnvKey }
    : { slugEnv: ReadableEnvKey };

function derivedMonitorSlug(id: string): string | undefined {
  const key = `SENTRY_${id.toUpperCase().replaceAll("-", "_")}_CRON_MONITOR_SLUG`;
  const slug = fieldOf(liveEnvironment(), key);
  return typeof slug === "string" ? slug : undefined;
}

function derivedSignals(id: string): CronSignals {
  const logName = `cron_${id.replaceAll("-", "_")}`;
  return {
    complete: `${logName}.scan_complete`,
    failed: `${logName}.scan_failed`,
    sentryScan: id,
    unavailable: "scan_unavailable",
  };
}

async function preparedOrAnswered<Prepared>(
  prepare: (request: Request) => Prepared | Response | Promise<Prepared | Response>,
  request: Request,
): Promise<Prepared | Response> {
  let passGoesOn = false;
  try {
    const prepared = await prepare(request);
    passGoesOn = !(prepared instanceof Response);
    return prepared;
  } finally {
    if (!passGoesOn) await flushLogs();
  }
}

export function cronRoute<Summary extends object, Id extends string, Prepared = undefined>(
  options: CronRouteOptions<Summary, Id, Prepared>,
): (request: Request) => Promise<Response> {
  const { id, crontab } = options;
  const signals = options.signals ?? derivedSignals(id);
  const configuredSlug = options.slugEnv ? readEnv(options.slugEnv) : derivedMonitorSlug(id);
  const monitorSlug = configuredSlug || options.monitorSlug || `diveday-${id}`;
  const monitorConfig = {
    schedule: { type: "crontab", value: crontab },
    checkinMargin: options.checkinMargin ?? 20,
    maxRuntime: options.maxRuntime ?? 10,
    timezone: "Etc/UTC",
  } as const;

  return async (request: Request): Promise<Response> => {
    const refusal = requireCronSecret(request);
    if (refusal) return refusal;

    let pass: () => Promise<Summary>;
    if (options.prepare) {
      const { run } = options;
      const prepared = await preparedOrAnswered(options.prepare, request);
      if (prepared instanceof Response) return prepared;
      pass = () => run(request, prepared);
    } else {
      const { run } = options;
      pass = () => run(request);
    }

    const checkInId = await sentry.captureCheckIn(
      { monitorSlug, status: "in_progress" },
      monitorConfig,
    );
    try {
      const summary = await pass();
      if (signals.complete) {
        log(signals.complete, "info", summary);
      }
      const ok = options.healthy ? options.healthy(summary) : true;
      if (ok) await noteCronOk(id, nowDate());
      await sentry.captureCheckIn({ checkInId, monitorSlug, status: ok ? "ok" : "error" });
      return Response.json(summary, { status: ok ? 200 : (options.unhealthyStatus ?? 200) });
    } catch (error) {
      await sentry.captureException(error, {
        tags: { cron_scan: signals.sentryScan },
      });
      // Never the message: it can quote a diver.
      log(signals.failed, "error", {
        scan: id,
        errorName: errorClassToken(error),
        errorCode: errorCodeToken(error),
      });
      await sentry.captureCheckIn({ checkInId, monitorSlug, status: "error" });
      return Response.json({ error: signals.unavailable }, { status: 503 });
    } finally {
      await flushLogs();
    }
  };
}
