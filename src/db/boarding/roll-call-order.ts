import { type AnyColumn, asc, desc, gt } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { crewMarks, seatMarks } from "@/db/schema";

/**
 * Storage order selects the row carrying the materialized causal projection;
 * neither receipt sequence nor capture clocks establish observation or decide
 * which original statement wins (ADR 20261112-roll-call-observes-evidence).
 * Capture clocks are retained separately for audit presentation. The earlier
 * timestamp-order policy is superseded. The `markOrder` lint rule refuses a
 * hand-written sort, newer-than comparison or alias anywhere but here.
 *
 * Each helper takes the view or table it orders, or an alias from `markWithNewer`.
 */
type OrderedMarks = { occurredAt: AnyColumn; createdAt: AnyColumn; seq: AnyColumn };

/** Latest stored projection row; its original statement need not be the effective result. */
export function newestMarkFirst(table: OrderedMarks) {
  return [desc(table.seq)] as const;
}

/** `orderBy(...oldestMarkFirst())`: the timeline order, as the export and the incident pack read it. */
export function oldestMarkFirst(table: OrderedMarks) {
  return [asc(table.seq)] as const;
}

/** True where `newer` was recorded after `older`, for a "no newer mark exists" anti-join. */
export function isNewerMark(newer: OrderedMarks, older: OrderedMarks) {
  return gt(newer.seq, older.seq);
}

/** Capture timestamps order an audit trail only, never evidence supersession. */
export function auditMarkFirst(table: OrderedMarks) {
  return [asc(table.occurredAt), asc(table.createdAt), asc(table.seq)] as const;
}

export function markWithNewer<Marks extends typeof seatMarks | typeof crewMarks>(
  marks: Marks,
  name: string,
) {
  const mark = alias(marks, name);
  const newer = alias(marks, `newer_${name}`);
  return { mark, newer, newerIsLater: isNewerMark(newer, mark) };
}
