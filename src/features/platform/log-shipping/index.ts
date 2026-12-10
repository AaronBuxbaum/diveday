/**
 * Where DiveDay's own structured log lines go once they have been written.
 *
 * `src/lib/platform/log.ts` stays the seam every call site uses; this directory is the
 * transport underneath it. Consumers only ever need two of these: `flushLogs`
 * at a boundary that must not lose its record, and `setFlushDeferrer` once per
 * server instance.
 */
export {
  flushLogs,
  recordLogLine,
  setFlushDeferrer,
} from "./cloudwatch";
