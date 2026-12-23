import { nowDate } from "@/lib/time/clock";

export type LogLevel = "info" | "warn" | "error";

type LogSink = (line: string, timestamp: number) => void;

/**
 * Where a line goes besides the console; installed once per server instance from
 * `src/instrumentation.ts`. Injected rather than imported so the CloudWatch SDK never reaches a
 * browser bundle through `src/i18n/on-error.ts`.
 */
let sink: LogSink | null = null;

/** Server-side only. */
export function setLogSink(next: LogSink | null): void {
  sink = next;
}

/** Ids and codes only: never a name, email, phone or medical data. Nothing enforces it at compile time. */
export type LogContext = Record<string, string | number | boolean | null | undefined>;

/**
 * One structured JSON line over `console`, also buffered for CloudWatch Logs
 * (ADR 20260806-cloudwatch-log-shipping); buffering never throws. `event` is a dotted code, and a
 * contract: the metric filters in `infra/lib/observability.ts` count it by its exact string.
 */
export type ScanCompleteEvent = `${string}.scan_complete`;

export function log(event: ScanCompleteEvent, level: "info", summary: object): void;
export function log(event: string, level: LogLevel, context?: LogContext): void;
export function log(event: string, level: LogLevel, context: object = {}): void {
  const time = nowDate();
  const line = JSON.stringify({ time: time.toISOString(), level, event, ...context });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
  sink?.(line, time.getTime());
}
