/** The transport under `src/lib/platform/log.ts`. Consumers need `flushLogs` at a boundary and `setFlushDeferrer` once per instance. */
export {
  flushLogs,
  recordLogLine,
  setFlushDeferrer,
} from "./cloudwatch";
