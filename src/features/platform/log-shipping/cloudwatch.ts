import { fieldOf } from "@/lib/platform/unknown-value";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowMs } from "@/lib/time/clock";
import { batchRecords, type LogRecord, MAX_BATCH_RECORDS } from "./cloudwatch-batch";
import { type CloudWatchLogsConfig, readCloudWatchLogsConfig } from "./cloudwatch-config";

/**
 * Ships `log()`'s lines to CloudWatch (ADR 20260806-cloudwatch-log-shipping). The console write is followed, never replaced, so every failure degrades to "the line is still on stdout".
 * Tested properties: nothing throws or rejects (`log()` runs in the Stripe webhook and roll call); the buffer is bounded and drops the oldest, counting them; repeated failure trips a breaker for the instance, reported once.
 */

export interface CloudWatchLogsSink {
  createLogStream(input: { logGroupName: string; logStreamName: string }): Promise<void>;
  putLogEvents(input: {
    logGroupName: string;
    logStreamName: string;
    logEvents: readonly LogRecord[];
  }): Promise<void>;
}

/** About 400 KB; the newest lines describe what is going wrong now. */
const MAX_BUFFERED_RECORDS = 2_000;

const MAX_CONSECUTIVE_FAILURES = 5;

/** `src/instrumentation.ts` installs Next's `after()`; injected because `src/lib` is framework-free and the fallback must run anywhere. */
export type FlushDeferrer = (task: () => Promise<void>) => void;

/** Batches one request's lines but stays prompt for a dev session; only the fallback uses it. */
const FALLBACK_FLUSH_DELAY_MS = 250;

const timerDeferrer: FlushDeferrer = (task) => {
  // allow-effects: over the limit when the rule was set
  const timer = setTimeout(() => {
    // `flushLogs` never rejects, but an unhandled rejection would kill the process.
    void task().catch(() => {});
  }, FALLBACK_FLUSH_DELAY_MS);
  // A log flush must never keep a script from exiting.
  if (typeof timer === "object" && "unref" in timer) timer.unref();
};

let deferFlush: FlushDeferrer = timerDeferrer;
let cachedConfig: CloudWatchLogsConfig | null | undefined;
let injectedSink: CloudWatchLogsSink | null = null;
let sinkPromise: Promise<CloudWatchLogsSink | null> | null = null;
let buffer: LogRecord[] = [];
let droppedRecords = 0;
let logStreamName: string | null = null;
let streamCreated = false;
let flushScheduled = false;
let inFlight: Promise<void> | null = null;
let consecutiveFailures = 0;
let shipperDisabled = false;

/** Called once per instance from `register()`. */
export function setFlushDeferrer(deferrer: FlushDeferrer): void {
  deferFlush = deferrer;
}

/** Matches `options.client` in the SES and Location adapters; `null` restores the real one. */
export function setLogShipperSink(sink: CloudWatchLogsSink | null): void {
  injectedSink = sink;
  sinkPromise = null;
}

/** For tests only. */
export function resetLogShipper(): void {
  deferFlush = timerDeferrer;
  cachedConfig = undefined;
  injectedSink = null;
  sinkPromise = null;
  buffer = [];
  droppedRecords = 0;
  logStreamName = null;
  streamCreated = false;
  flushScheduled = false;
  inFlight = null;
  consecutiveFailures = 0;
  shipperDisabled = false;
}

/** Read once: `log()` is on the hot path. */
function config(): CloudWatchLogsConfig | null {
  if (cachedConfig === undefined) cachedConfig = readCloudWatchLogsConfig();
  return cachedConfig;
}

/** The date is a reading aid only: CloudWatch indexes by each event's timestamp. */
function streamNameFor(environment: string): string {
  const day = calendarDateInTimezone(new Date(nowMs()), "UTC");
  const instance = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? `${nowMs().toString(36)}`;
  return `${day}/${environment}/${instance}`;
}

async function resolveSink(target: CloudWatchLogsConfig): Promise<CloudWatchLogsSink | null> {
  if (injectedSink) return injectedSink;
  if (!sinkPromise) sinkPromise = createSdkSink(target);
  return sinkPromise;
}

/** Loaded on first flush only: a static import would put the client in every route's cold start, configured or not. */
async function createSdkSink(target: CloudWatchLogsConfig): Promise<CloudWatchLogsSink | null> {
  try {
    const { CloudWatchLogsClient, CreateLogStreamCommand, PutLogEventsCommand } = await import(
      "@aws-sdk/client-cloudwatch-logs"
    );
    const client = new CloudWatchLogsClient({
      region: target.region,
      credentials: {
        accessKeyId: target.accessKeyId,
        secretAccessKey: target.secretAccessKey,
      },
      // A failing flush holds a serverless invocation open; the next flush retries anyway.
      maxAttempts: 2,
    });
    return {
      async createLogStream(input) {
        await client.send(new CreateLogStreamCommand(input));
      },
      async putLogEvents(input) {
        await client.send(
          new PutLogEventsCommand({
            logGroupName: input.logGroupName,
            logStreamName: input.logStreamName,
            logEvents: input.logEvents.map((record) => ({
              timestamp: record.timestamp,
              message: record.message,
            })),
          }),
        );
      },
    };
  } catch {
    return null;
  }
}

/** Not through `log()`, which would re-buffer the report. Shape only: an AWS exception can echo request content. */
function noteFailure(error: unknown): void {
  consecutiveFailures += 1;
  const errorName = fieldOf(error, "name");
  const httpStatus = fieldOf(fieldOf(error, "$metadata"), "httpStatusCode");
  const detail = {
    time: new Date(nowMs()).toISOString(),
    level: "warn",
    event: "cloudwatch_shipper.flush_failed",
    error: typeof errorName === "string" ? errorName : "unknown",
    status: typeof httpStatus === "number" ? httpStatus : null,
    consecutiveFailures,
  };
  if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    shipperDisabled = true;
    console.warn(JSON.stringify({ ...detail, event: "cloudwatch_shipper.disabled" }));
    return;
  }
  // Only the first failure: a wrong credential fails every flush.
  if (consecutiveFailures === 1) console.warn(JSON.stringify(detail));
}

function overflowRecord(count: number): LogRecord {
  return {
    timestamp: nowMs(),
    message: JSON.stringify({
      time: new Date(nowMs()).toISOString(),
      level: "warn",
      event: "cloudwatch_shipper.buffer_overflow",
      dropped: count,
    }),
  };
}

async function drain(): Promise<void> {
  flushScheduled = false;
  const target = config();
  if (!target || shipperDisabled) {
    // Nothing will collect these, and the console has every one.
    buffer = [];
    droppedRecords = 0;
    return;
  }
  if (buffer.length === 0 && droppedRecords === 0) return;

  const records = buffer;
  buffer = [];
  if (droppedRecords > 0) {
    records.push(overflowRecord(droppedRecords));
    droppedRecords = 0;
  }

  const sink = await resolveSink(target);
  if (!sink) {
    noteFailure(new Error("sink_unavailable"));
    return;
  }

  try {
    if (!logStreamName) logStreamName = streamNameFor(target.environment);
    if (!streamCreated) {
      try {
        await sink.createLogStream({
          logGroupName: target.logGroupName,
          logStreamName: logStreamName,
        });
      } catch (error) {
        // A recycled instance reusing the name is normal; anything else is a real failure.
        if (fieldOf(error, "name") !== "ResourceAlreadyExistsException") throw error;
      }
      streamCreated = true;
    }

    for (const batch of batchRecords(records)) {
      await sink.putLogEvents({
        logGroupName: target.logGroupName,
        logStreamName: logStreamName,
        logEvents: batch,
      });
    }
    consecutiveFailures = 0;
  } catch (error) {
    // Not re-buffered: it would grow the buffer during the incident that broke flushing.
    streamCreated = false;
    noteFailure(error);
  }
}

/** Never rejects. Awaited where the record matters more than the millisecond (cron routes, `/api/vitals`); elsewhere the deferrer runs it. */
export async function flushLogs(): Promise<void> {
  const previous = inFlight;
  if (previous) await previous;
  const task = drain().catch(() => {});
  inFlight = task;
  try {
    await task;
  } finally {
    if (inFlight === task) inFlight = null;
  }
}

/** After the console write, never instead of it. */
export function recordLogLine(message: string, timestamp: number): void {
  if (!config() || shipperDisabled) return;

  buffer.push({ timestamp, message });
  if (buffer.length > MAX_BUFFERED_RECORDS) {
    buffer.shift();
    droppedRecords += 1;
  }

  // A full batch ships now, bounding the buffer, but never while one is in flight.
  if (buffer.length >= MAX_BATCH_RECORDS && !inFlight) {
    void flushLogs();
    return;
  }

  if (flushScheduled) return;
  flushScheduled = true;
  try {
    deferFlush(flushLogs);
  } catch {
    // `after()` throws with no request (build, timer, script); the line ships inline.
    flushScheduled = false;
    void flushLogs();
  }
}
