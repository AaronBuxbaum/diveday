import { and, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { rollCallEventsBothSubjects } from "@/db/schema";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import { canonicalRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import type { manifestRollCallReads } from "./roll-call-causal-store";
import { markKindIs } from "./roll-call-subject";

type CausalReads = Awaited<ReturnType<typeof manifestRollCallReads>>["causal"];

export function standingFrontier(
  causal: CausalReads,
  subject: `${"seat" | "crew"}:${string}`,
  checkpoint: RollCallCheckpoint,
): string[] {
  const context = causal.contexts.get(`${subject.toLowerCase()}/${checkpoint}`);
  return context ? [...context.observedEvidenceIds].sort() : [];
}

/** A newer frontier is safe only when this device observed accepted descendants of the same signed copy. */
export async function offlineFrontierMatches(
  db: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    checkpoint: RollCallCheckpoint;
    meetingDay: number;
    subject: { bookingId: string } | { personId: string };
    snapshotId: string;
    captured: readonly string[];
    current: readonly string[];
    observed: readonly string[];
  },
): Promise<boolean> {
  const observed = new Set(input.observed.map((id) => id.toLowerCase()));
  const captured = new Set(input.captured.map((id) => id.toLowerCase()));
  const current = input.current.map((id) => id.toLowerCase());
  if (current.length !== observed.size || current.some((id) => !observed.has(id))) return false;
  const descendants = current.filter((id) => !captured.has(id));
  if (descendants.length === 0) return current.length === captured.size;
  if (descendants.some((id) => !id.startsWith("client:"))) return false;
  const rows = await db
    .select()
    .from(rollCallEventsBothSubjects)
    .where(
      and(
        eq(rollCallEventsBothSubjects.shopId, input.shopId),
        eq(rollCallEventsBothSubjects.tripId, input.tripId),
        eq(rollCallEventsBothSubjects.checkpoint, input.checkpoint),
        eq(rollCallEventsBothSubjects.meetingDay, input.meetingDay),
        eq(rollCallEventsBothSubjects.source, "offline"),
        markKindIs(rollCallEventsBothSubjects, "bookingId" in input.subject ? "seat" : "crew"),
        "bookingId" in input.subject
          ? eq(rollCallEventsBothSubjects.bookingId, input.subject.bookingId)
          : eq(rollCallEventsBothSubjects.crewPersonId, input.subject.personId),
        sql`lower(${rollCallEventsBothSubjects.captureContext}->>'offlineSnapshotId') = ${input.snapshotId.toLowerCase()}`,
      ),
    )
    .limit(10001);
  if (rows.length > 10000) return false;
  const byId = new Map(rows.map((row) => [canonicalRollCallEvidenceId(row), row]));
  const reached = new Set<string>();
  const visiting = new Set<string>();
  const completed = new Set<string>();
  const stack = descendants.map((id) => ({ id, exiting: false }));
  let edges = 0;
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { id } = item;
    if (item.exiting) {
      visiting.delete(id);
      completed.add(id);
      continue;
    }
    if (completed.has(id)) continue;
    if (captured.has(id)) {
      reached.add(id);
      continue;
    }
    if (visiting.has(id)) return false;
    const row = byId.get(id);
    if (
      !row ||
      JSON.stringify(row.captureContext?.offlineWitnessFrontier) !==
        JSON.stringify([...captured].sort())
    )
      return false;
    const predecessors = row.observedEvidenceIds ?? [];
    edges += predecessors.length;
    if (edges > 200000) return false;
    visiting.add(id);
    stack.push({ id, exiting: true });
    for (const prior of predecessors) stack.push({ id: prior.toLowerCase(), exiting: false });
  }
  return [...captured].every((id) => reached.has(id) || current.includes(id));
}
