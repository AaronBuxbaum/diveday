import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";

type SavedRow = {
  bookingId?: string;
  id?: string | null;
  rollCall?: {
    state: RollCallCausalContext["evidence"][number]["status"];
    occurredAt: string;
    recordedByName: string;
    note?: string | null;
    implied?: boolean;
  };
  rollCallContext?: RollCallCausalContext;
};

type SavedCopy = {
  rollCallDayBoundaries?: readonly unknown[] | null;
  manifests: readonly { checkpoint: string; divers: SavedRow[]; crew: SavedRow[] }[];
};

/**
 * Give every saved mark the server's evidence for it, as the manifest read
 * always does: one identified statement per row that carries a mark of its
 * own. A fixture that sets `rollCall` by hand calls this before reading the
 * copy; a row that already has a context keeps it. Mutates and returns the copy.
 */
export function withSavedEvidence<T extends SavedCopy>(copy: T): T {
  const meetingDay = (copy.rollCallDayBoundaries?.length ?? 0) > 0 ? -1 : 0;
  for (const manifest of copy.manifests)
    for (const row of [...manifest.divers, ...manifest.crew])
      if (!row.rollCallContext) withSavedMark(row, meetingDay);
  return copy;
}

/**
 * One row's mark as the server's identified statement (see
 * {@link withSavedEvidence}). It replaces any context the row had, so call it
 * right after setting the mark.
 */
export function withSavedMark<T extends SavedRow | undefined>(row: T, meetingDay = 0): T {
  if (!row) return row;
  const mark = row.rollCall;
  if (!mark || mark.implied) return row;
  const id = `server:${crypto.randomUUID()}`;
  row.rollCallContext = {
    meetingDay,
    observedEvidenceIds: [id],
    conflict: false,
    orderingUnknown: false,
    unknownMeetingDay: meetingDay === -1,
    evidence: [
      {
        id,
        status: mark.state,
        occurredAt: mark.occurredAt,
        recordedByName: mark.recordedByName,
        note: mark.note ?? null,
        meetingDay,
        observedEvidenceIds: [],
      },
    ],
  };
  return row;
}

/** {@link withSavedEvidence} over a saved envelope's copy. */
export function withSavedEnvelope<T extends { snapshot: SavedCopy }>(envelope: T): T {
  withSavedEvidence(envelope.snapshot);
  return envelope;
}
