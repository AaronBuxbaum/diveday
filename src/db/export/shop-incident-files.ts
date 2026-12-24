import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import type { ShopExportContext } from ".";
import type { ExportFileSpec } from "./tables";

type RecipientRow = ShopExportContext["incidentRecipientRows"][number];

/** The people of one report with this instant, in the order they were told. */
function peopleToldAt(
  rows: readonly RecipientRow[],
  reportId: string,
  at: "alarmReachedAt" | "allClearSentAt",
): string[] {
  return rows
    .flatMap((row) => {
      const toldAt = row.reportId === reportId ? row[at] : null;
      return toldAt ? [{ personId: row.personId, toldAt }] : [];
    })
    .toSorted((a, b) => a.toldAt.getTime() - b.toldAt.getTime())
    .map((row) => row.personId);
}

function idsAndNames(ids: readonly string[], personName: ReadonlyMap<string, string>) {
  if (ids.length === 0) return [null, null];
  return [ids.join("; "), ids.map((id) => personName.get(id) ?? "").join("; ")];
}

export const INCIDENT_FILES: ExportFileSpec<ShopExportContext>[] = [
  {
    file: "incident_reports.csv",
    header: [
      "id",
      "trip_id",
      "trip_title",
      "trip_starts_at",
      "status",
      "occurred_at",
      "dive_site_id",
      "location_text",
      "what_happened",
      "kind",
      "severity",
      "first_aid_given",
      "oxygen_given",
      "oxygen_minutes",
      "emergency_services_called",
      "handover_kind",
      "handover_detail",
      "handed_over_at",
      "follow_up",
      "created_by_person_id",
      "created_by_name",
      "created_at",
      "updated_at",
      "filed_at",
      "filed_by_person_id",
      "filed_by_name",
      "legal_hold_at",
      "deleted_at",
      "deleted_by_person_id",
      "deleted_by_name",
      "missing_alert_raised_at",
      "missing_alert_raised_by_person_id",
      "missing_alert_raised_by_name",
      "missing_alert_sent_at",
      "missing_alert_reached_person_ids",
      "missing_alert_reached_names",
      "missing_found_at",
      "missing_found_by_person_id",
      "missing_found_by_name",
      "missing_all_clear_sent_at",
      "missing_all_clear_sent_person_ids",
      "missing_all_clear_sent_names",
    ],
    rows: ({
      personName,
      tripTitle,
      tripStartsAt,
      incidentReportRows,
      incidentRecipientRows,
    }) => {
      const told = (reportId: string, at: "alarmReachedAt" | "allClearSentAt") =>
        idsAndNames(peopleToldAt(incidentRecipientRows, reportId, at), personName);
      return incidentReportRows.map((row) => [
        row.id,
        row.tripId,
        tripTitle.get(row.tripId),
        tripStartsAt.get(row.tripId),
        row.status,
        row.occurredAt,
        row.diveSiteId,
        row.locationText,
        row.whatHappened,
        row.kind,
        row.severity,
        row.firstAidGiven,
        row.oxygenGiven,
        row.oxygenMinutes,
        row.emergencyServicesCalled,
        row.handoverKind,
        row.handoverDetail,
        row.handedOverAt,
        row.followUp,
        row.createdByPersonId,
        personName.get(row.createdByPersonId),
        row.createdAt,
        row.updatedAt,
        row.filedAt,
        row.filedByPersonId,
        row.filedByPersonId ? personName.get(row.filedByPersonId) : null,
        row.legalHoldAt,
        row.deletedAt,
        row.deletedByPersonId,
        row.deletedByPersonId ? personName.get(row.deletedByPersonId) : null,
        row.missingAlertRaisedAt,
        row.missingAlertRaisedByPersonId,
        row.missingAlertRaisedByPersonId ? personName.get(row.missingAlertRaisedByPersonId) : null,
        row.missingAlertSentAt,
        ...told(row.id, "alarmReachedAt"),
        row.missingFoundAt,
        row.missingFoundByPersonId,
        row.missingFoundByPersonId ? personName.get(row.missingFoundByPersonId) : null,
        row.missingAllClearSentAt,
        ...told(row.id, "allClearSentAt"),
      ]);
    },
    note: EXPORT_FILE_NOTES["incident_reports.csv"],
  },
  {
    file: "incident_report_people.csv",
    header: [
      "id",
      "report_id",
      "booking_id",
      "person_id",
      "person_name",
      "outsider_name",
      "involvement",
      "created_at",
    ],
    rows: ({ personName, bookingPerson, incidentPersonRows }) =>
      incidentPersonRows.map((row) => {
        const personId = row.personId ?? (row.bookingId ? bookingPerson.get(row.bookingId) : null);
        return [
          row.id,
          row.reportId,
          row.bookingId,
          row.personId,
          personId ? personName.get(personId) : null,
          row.outsiderName,
          row.involvement,
          row.createdAt,
        ];
      }),
    note: EXPORT_FILE_NOTES["incident_report_people.csv"],
  },
  {
    file: "incident_report_addenda.csv",
    header: ["id", "report_id", "body", "author_person_id", "author_name", "created_at"],
    rows: ({ personName, incidentAddendumRows }) =>
      incidentAddendumRows.map((row) => [
        row.id,
        row.reportId,
        row.body,
        row.authorPersonId,
        personName.get(row.authorPersonId),
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["incident_report_addenda.csv"],
  },
];
