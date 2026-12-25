import { type AwayNoteReader, awayNoteFor } from "@/lib/crew-and-boats/crew-requests";
import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { STAFF_CREDENTIALS_CSV, shopFile } from "./shared-files";
import type { ShopExportContext } from "./shop-context";
import type { ExportFileSpec } from "./tables";

/**
 * Who reads the away notes the shop export hands over: only someone
 * `can(…, "exportShopData")` admits downloads the bundle, and `authz.test.ts` pins
 * every such role set as a `can(…, "readCrewAwayNote")` reader.
 */
const EXPORT_AWAY_NOTE_READER: AwayNoteReader = { personId: undefined, canReadCrewAwayNote: true };

export const CREW_FILES: ExportFileSpec<ShopExportContext>[] = [
  {
    file: "trip_assignments.csv",
    header: [
      "trip_id",
      "trip_title",
      "trip_starts_at",
      "person_id",
      "person_name",
      "roles",
      "trip_role",
      "assigned_by_person_id",
      "assigned_by_name",
      "training_plan_instructor_person_id",
      "training_plan_by_person_id",
      "training_plan_at",
      "cover_asked_at",
    ],
    rows: ({ personName, personRolesText, tripTitle, tripStartsAt, assignmentRows }) =>
      assignmentRows.map((row) => [
        row.tripId,
        tripTitle.get(row.tripId),
        tripStartsAt.get(row.tripId),
        row.personId,
        personName.get(row.personId),
        personRolesText(row.personId),
        row.tripRole,
        row.assignedByPersonId,
        row.assignedByPersonId ? personName.get(row.assignedByPersonId) : null,
        row.trainingPlanInstructorPersonId,
        row.trainingPlanByPersonId,
        row.trainingPlanAt,
        row.coverAskedAt,
      ]),
    note: EXPORT_FILE_NOTES["trip_assignments.csv"],
  },
  {
    file: "staff_shifts.csv",
    header: [
      "id",
      "person_id",
      "person_name",
      "starts_at",
      "ends_at",
      "note",
      "created_by_person_id",
      "created_by_name",
      "created_at",
    ],
    rows: ({ personName, staffShiftRows }) =>
      staffShiftRows.map(({ staff_shifts: row }) => [
        row.id,
        row.personId,
        personName.get(row.personId),
        row.startsAt,
        row.endsAt,
        row.note,
        row.createdByPersonId,
        row.createdByPersonId ? personName.get(row.createdByPersonId) : null,
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["staff_shifts.csv"],
  },
  {
    file: "crew_availability_blocks.csv",
    header: [
      "id",
      "person_id",
      "person_name",
      "starts_on",
      "ends_on",
      "note",
      "status",
      "decided_by_person_id",
      "decided_at",
      "decision_note",
      "created_by_person_id",
      "created_by_name",
      "created_at",
    ],
    rows: ({ personName, crewAwayRows }) =>
      crewAwayRows.map((row) => [
        row.id,
        row.personId,
        personName.get(row.personId),
        row.startsOn,
        row.endsOn,
        awayNoteFor(row, EXPORT_AWAY_NOTE_READER),
        row.status,
        row.decidedByPersonId,
        row.decidedAt,
        row.decisionNote,
        row.createdByPersonId,
        personName.get(row.createdByPersonId),
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["crew_availability_blocks.csv"],
  },
  {
    file: "crew_away_acknowledgements.csv",
    header: [
      "id",
      "trip_id",
      "trip_title",
      "person_id",
      "person_name",
      "acknowledged_by_person_id",
      "acknowledged_by_name",
      "created_at",
      "deleted_at",
      "cleared_by_person_id",
      "cleared_by_name",
    ],
    rows: ({ personName, tripTitle, crewAwayAcknowledgementRows }) =>
      crewAwayAcknowledgementRows.map((row) => [
        row.id,
        row.tripId,
        tripTitle.get(row.tripId),
        row.personId,
        personName.get(row.personId),
        row.acknowledgedByPersonId,
        row.acknowledgedByPersonId ? personName.get(row.acknowledgedByPersonId) : null,
        row.createdAt,
        row.deletedAt,
        row.clearedByPersonId,
        row.clearedByPersonId ? personName.get(row.clearedByPersonId) : null,
      ]),
    note: EXPORT_FILE_NOTES["crew_away_acknowledgements.csv"],
  },
  {
    file: "crew_assignment_requests.csv",
    header: [
      "id",
      "trip_id",
      "trip_title",
      "person_id",
      "person_name",
      "requested_at",
      "decision",
      "decided_at",
      "decided_by_person_id",
      "decided_by_name",
      "created_at",
    ],
    rows: ({ personName, tripTitle, crewRequestRows }) =>
      crewRequestRows.map((row) => [
        row.id,
        row.tripId,
        tripTitle.get(row.tripId),
        row.personId,
        personName.get(row.personId),
        row.requestedAt,
        row.decision,
        row.decidedAt,
        row.decidedByPersonId,
        row.decidedByPersonId ? personName.get(row.decidedByPersonId) : null,
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["crew_assignment_requests.csv"],
  },
  shopFile(STAFF_CREDENTIALS_CSV),
  {
    file: "staff_credential_history.csv",
    header: ["credential_id", "event", "kind", "issued_at", "renews_at", "active", "recorded_at"],
    rows: ({ staffCredentialHistoryRows }) =>
      staffCredentialHistoryRows.map((row) => [
        row.credentialId,
        row.event,
        row.kind,
        row.issuedAt,
        row.renewsAt,
        row.active,
        row.recordedAt,
      ]),
    note: EXPORT_FILE_NOTES["staff_credential_history.csv"],
  },
];
