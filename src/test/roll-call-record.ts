import type { RollCallRecord } from "@/lib/boarding/roll-call";

export function aRollCallRecord(overrides: Partial<RollCallRecord> = {}): RollCallRecord {
  return {
    state: "boarded",
    evidenceConflict: false,
    occurredAt: new Date("2026-09-11T12:22:00.000Z"),
    recordedByName: "Keiko Tanaka",
    note: null,
    eventId: "event-1",
    ...overrides,
  };
}
