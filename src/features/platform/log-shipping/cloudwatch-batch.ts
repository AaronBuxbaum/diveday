/** `PutLogEvents` arithmetic, pure: CloudWatch rejects an oversized batch outright, and a rejected batch is lost. */

import { utf8ByteLength } from "@/lib/platform/text";

export type LogRecord = {
  /** CloudWatch orders and retains by this, not by arrival. */
  readonly timestamp: number;
  readonly message: string;
};

/** Every event counts its UTF-8 bytes plus a 26-byte envelope, per event and per batch. */
export const EVENT_OVERHEAD_BYTES = 26;

/** Rejected, not truncated. */
export const MAX_EVENT_BYTES = 262_144;

export const MAX_BATCH_BYTES = 1_048_576;

/** A tenth of AWS's 10,000: a batch is retried whole, so a smaller one loses less. */
export const MAX_BATCH_RECORDS = 1_000;

/** A real, countable code rather than a marker spliced onto a broken string. */
export const TRUNCATION_EVENT = "cloudwatch_shipper.line_truncated";

function cutToBytes(value: string, budget: number): string {
  const encoded = new TextEncoder().encode(value);
  if (encoded.length <= budget) return value;
  let end = Math.max(0, budget);
  // Never split a multi-byte character into `U+FFFD`.
  while (end > 0 && ((encoded[end] ?? 0) & 0b1100_0000) === 0b1000_0000) end -= 1;
  return new TextDecoder().decode(encoded.subarray(0, end));
}

/** A valid JSON line saying so: every metric filter depends on each line parsing. The head is carried as an escaped field, halved until the line fits, since escaping can grow it. */
export function truncateMessage(message: string): string {
  const limit = MAX_EVENT_BYTES - EVENT_OVERHEAD_BYTES;
  const originalBytes = utf8ByteLength(message);
  if (originalBytes <= limit) return message;

  // Leaves generous room for the wrapper's own keys and any escaping growth.
  let headBudget = Math.floor(limit / 2);
  for (;;) {
    const line = JSON.stringify({
      event: TRUNCATION_EVENT,
      truncated: true,
      originalBytes,
      head: cutToBytes(message, headBudget),
    });
    if (utf8ByteLength(line) <= limit || headBudget === 0) return line;
    headBudget = Math.floor(headBudget / 2);
  }
}

/** `PutLogEvents` requires chronological batches, so records are never reordered. */
export function batchRecords(records: readonly LogRecord[]): LogRecord[][] {
  const batches: LogRecord[][] = [];
  let current: LogRecord[] = [];
  let currentBytes = 0;

  for (const record of records) {
    const message = truncateMessage(record.message);
    const size = utf8ByteLength(message) + EVENT_OVERHEAD_BYTES;
    if (
      current.length >= MAX_BATCH_RECORDS ||
      (current.length > 0 && currentBytes + size > MAX_BATCH_BYTES)
    ) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push({ timestamp: record.timestamp, message });
    currentBytes += size;
  }

  if (current.length > 0) batches.push(current);
  return batches;
}
