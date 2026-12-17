import { requireCronSecret } from "@/features/platform/cron-auth";
import { flushLogs } from "@/features/platform/log-shipping";
import { sentry } from "@/features/platform/sentry-server";
import { type ReadableEnvKey, readEnv } from "@/lib/platform/env";
import { errorClassToken, errorCodeToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";

/**
 * A scheduled route is a name, a schedule and a body; this is the shared frame. Contracts:
 * - The gate runs first (`requireCronSecret`): a refused probe reaches no check-in, database or provider.
 * - `cron_<id>.scan_failed` is a CloudWatch alarm contract; `infra/lib/observability.test.ts` reads it from the `cronRoute({ id })` call.
 * - A thrown pass reaches Sentry whole; its log line carries only class and driver code.
 * `maxDuration` is not an option: Next reads it statically from the route file's own export.
 */
export type CronRouteOptions<Summary = unknown, Id extends string = string> = {
  id: Id;
  /** config/crons.json; Sentry decides a missed check-in from it. */
  crontab: string;
  checkinMargin?: number;
  /** Above `maxDuration`. */
  maxRuntime?: number;
  /** A monitor that predates the shape keeps its identity. */
  monitorSlug?: string;
  run: (request: Request) => Promise<Summary>;
  /** False answers 200 but checks in as error, for routes whose isolated scans can fail. Omitted, ok. */
  healthy?: (summary: Summary) => boolean;
} & SlugEnvOption<Id>;

type Snake<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Head}_${Snake<Tail>}`
  : S;

type DerivedSlugEnv<Id extends string> = `SENTRY_${Uppercase<Snake<Id>>}_CRON_MONITOR_SLUG`;

type SlugEnvOption<Id extends string> =
  DerivedSlugEnv<Id> extends ReadableEnvKey
    ? { slugEnv?: ReadableEnvKey }
    : { slugEnv: ReadableEnvKey };

function derivedSlugEnv<Id extends string>(id: Id): DerivedSlugEnv<Id> {
  return `SENTRY_${id.toUpperCase().replaceAll("-", "_")}_CRON_MONITOR_SLUG` as DerivedSlugEnv<Id>;
}

export function cronRoute<Summary, Id extends string>(
  options: CronRouteOptions<Summary, Id>,
): (request: Request) => Promise<Response> {
  const { id, crontab, run } = options;
  const logName = `cron_${id.replaceAll("-", "_")}`;
  const slugEnv = options.slugEnv ?? (derivedSlugEnv(id) as ReadableEnvKey);
  const monitorSlug = readEnv(slugEnv) || options.monitorSlug || `diveday-${id}`;
  const monitorConfig = {
    schedule: { type: "crontab", value: crontab },
    checkinMargin: options.checkinMargin ?? 20,
    maxRuntime: options.maxRuntime ?? 10,
    timezone: "Etc/UTC",
  } as const;

  return async (request: Request): Promise<Response> => {
    const refusal = requireCronSecret(request);
    if (refusal) return refusal;

    const checkInId = await sentry.captureCheckIn(
      { monitorSlug, status: "in_progress" },
      monitorConfig,
    );
    try {
      const summary = await run(request);
      log(`${logName}.scan_complete`, "info", summary as Parameters<typeof log>[2]);
      const ok = options.healthy ? options.healthy(summary) : true;
      await sentry.captureCheckIn({ checkInId, monitorSlug, status: ok ? "ok" : "error" });
      return Response.json(summary);
    } catch (error) {
      await sentry.captureException(error, {
        tags: { cron_scan: id },
      });
      // Never the message: it can quote a diver.
      log(`${logName}.scan_failed`, "error", {
        scan: id,
        errorName: errorClassToken(error),
        errorCode: errorCodeToken(error),
      });
      await sentry.captureCheckIn({ checkInId, monitorSlug, status: "error" });
      return Response.json({ error: "scan_unavailable" }, { status: 503 });
    } finally {
      await flushLogs();
    }
  };
}
