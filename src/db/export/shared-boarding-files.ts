import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { nameOf, type ShopRow, sharedFile } from "./shared-files";

// Diver: `note` (a free-text field staff can type at the rail) is
// Diver: deliberately not a column here — see activity_events in "Not
// Diver: included": free text on this table can name a different diver, and
// Diver: safely redacting it needs the same sweep the erasure path uses.
export const ROLL_CALL_EVENTS_CSV = sharedFile<ShopRow<"rollCallRows">>({
  file: "roll_call_events.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "trip_id", in: "shop", value: (row) => row.tripId },
    { header: "trip_title", in: "both", value: (row, { tripTitle }) => tripTitle.get(row.tripId) },
    {
      header: "trip_starts_at",
      in: "both",
      value: (row, { tripStartsAt }) => tripStartsAt.get(row.tripId),
    },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    {
      header: "person_id",
      in: "shop",
      value: (row, { bookingPerson }) => bookingPerson.get(row.bookingId),
    },
    {
      header: "person_name",
      in: "shop",
      value: (row, { bookingPerson, personName }) =>
        nameOf(personName, bookingPerson.get(row.bookingId)),
    },
    { header: "status", in: "both", value: (row) => row.statementStatus ?? row.status },
    { header: "statement_status", in: "both", value: (row) => row.statementStatus ?? row.status },
    {
      header: "capture_context",
      in: "both",
      value: (row) => (row.captureContext === null ? null : JSON.stringify(row.captureContext)),
    },
    { header: "effective_status", in: "both", value: (row) => row.status },
    {
      header: "observed_evidence_ids",
      in: "both",
      value: (row) =>
        row.observedEvidenceIds === null ? null : JSON.stringify(row.observedEvidenceIds),
    },
    { header: "reconciles_evidence", in: "both", value: (row) => row.reconcilesEvidence },
    { header: "meeting_day", in: "both", value: (row) => row.meetingDay },
    {
      header: "causal_frontier",
      in: "both",
      value: (row) => (row.causalFrontier === null ? null : JSON.stringify(row.causalFrontier)),
    },
    { header: "evidence_conflict", in: "both", value: (row) => row.evidenceConflict },
    {
      header: "evidence_ordering_unknown",
      in: "both",
      value: (row) => row.evidenceOrderingUnknown,
    },
    { header: "checkpoint", in: "both", value: (row) => row.checkpoint },
    { header: "source", in: "shop", value: (row) => row.source },
    { header: "client_event_id", in: "shop", value: (row) => row.clientEventId },
    { header: "retracts_event_id", in: "shop", value: (row) => row.retractsEventId },
    { header: "offline_snapshot_saved_at", in: "shop", value: (row) => row.offlineSnapshotSavedAt },
    { header: "recorded_by_person_id", in: "shop", value: (row) => row.recordedByPersonId },
    {
      header: "recorded_by_name",
      in: "both",
      value: (row, { personName }) => personName.get(row.recordedByPersonId),
    },
    { header: "note", in: "shop", value: (row) => row.note },
    // What readiness said when a diver was counted aboard: the
    // evidence behind "counted aboard while blocked", which is recomputed live
    // and so cannot be rebuilt afterwards. Codes only, `;`-joined.
    { header: "readiness_status", in: "both", value: (row) => row.readinessStatus },
    {
      header: "readiness_blockers",
      in: "both",
      value: (row) => row.readinessBlockers?.map((blocker) => blocker.code).join(";") ?? null,
    },
    {
      header: "certification_snapshot",
      in: "both",
      value: (row) =>
        row.certificationSnapshot === null
          ? null
          : JSON.stringify(
              row.certificationSnapshot.map(({ reviewedByPersonId: _reviewerId, ...card }) => card),
            ),
    },
    {
      header: "certification_snapshot_started_at",
      in: "both",
      value: (row) => row.certificationSnapshotStartedAt,
    },
    {
      header: "certification_snapshot_captured_at",
      in: "both",
      value: (row) => row.certificationSnapshotCapturedAt,
    },
    { header: "occurred_at", in: "both", value: (row) => row.occurredAt },
    { header: "created_at", in: "shop", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ rollCallRows }) => rollCallRows,
    note: EXPORT_FILE_NOTES["roll_call_events.csv"],
  },
  diver: {
    rows: ({ rollCallRows }) => rollCallRows,
    note: "This diver's own boarding and roll-call record.",
  },
});

// Shop: One row per member, diver or crew (ADR 20260804-buddy-teams).
// Shop: `person_id` resolves to the same thing either way — the human — so a
// Shop: reader who only cares "who was on this team" reads one column;
// Shop: `member_kind` is what tells them whether that human held a seat.
// Diver: Only this diver's own membership row per team: filtered to their
// Diver: own bookings/crew id, so another member's row is never selected in
// Diver: the first place — see the module docblock.
export const BUDDY_PAIRS_CSV = sharedFile<ShopRow<"buddyPairRows">>({
  file: "buddy_teams.csv",
  columns: [
    { header: "pair_id", in: "both", value: (row) => row.pairId },
    { header: "trip_id", in: "shop", value: (row) => row.tripId },
    { header: "trip_title", in: "both", value: (row, { tripTitle }) => tripTitle.get(row.tripId) },
    {
      header: "trip_starts_at",
      in: "both",
      value: (row, { tripStartsAt }) => tripStartsAt.get(row.tripId),
    },
    { header: "member_kind", in: "both", value: (row) => (row.bookingId ? "diver" : "crew") },
    { header: "booking_id", in: "shop", value: (row) => row.bookingId },
    { header: "crew_person_id", in: "shop", value: (row) => row.crewPersonId },
    {
      header: "person_id",
      in: "shop",
      value: (row, { bookingPerson }) =>
        row.bookingId ? (bookingPerson.get(row.bookingId) ?? null) : row.crewPersonId,
    },
    {
      header: "person_name",
      in: "shop",
      value: (row, { bookingPerson, personName }) =>
        nameOf(personName, row.bookingId ? bookingPerson.get(row.bookingId) : row.crewPersonId),
    },
    { header: "paired_by_person_id", in: "shop", value: (row) => row.pairedByPersonId },
    {
      header: "paired_by_name",
      in: "both",
      value: (row, { personName }) => personName.get(row.pairedByPersonId),
    },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: { rows: ({ buddyPairRows }) => buddyPairRows, note: EXPORT_FILE_NOTES["buddy_teams.csv"] },
  diver: {
    rows: ({ buddyPairRows }) => buddyPairRows,
    note: "Buddy teams this diver was recorded on. Other members are not named here.",
  },
});
