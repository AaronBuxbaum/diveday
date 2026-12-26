import { and, eq, isNull, sql } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { sendMissingDiverAlerts } from "@/db/boarding/missing-diver-alerts";
import type { AppDb } from "@/db/client";
import { recordTripActivity } from "@/db/platform/operations";
import {
  bookings,
  diveSites,
  incidentReportAddenda,
  incidentReportPeople,
  incidentReports,
} from "@/db/schema";
import { isStaff } from "@/lib/accounts/authz";
import { log } from "@/lib/platform/log";
import {
  INCIDENT_SHORT_TEXT_MAX,
  INCIDENT_TEXT_MAX,
  type IncidentDraftFields,
  type IncidentFilingGap,
  type IncidentInvolvement,
  incidentFilingGaps,
  mayDecideIncidentRecord,
} from "@/lib/safety/incident-reports";
import { nowDate } from "@/lib/time/clock";
import {
  type IncidentWriteRefusal,
  liveReport,
  lockForWrite,
  type Senders,
  type WriteTarget,
} from "./incident-report-access";

export type { MissingSubject } from "@/db/boarding/missing-subject";

/** Save a draft's fields. A filed report is refused: it changes only by addendum. */
export async function recordIncidentDraft(
  db: AppDb,
  input: WriteTarget & { fields: IncidentDraftFields },
): Promise<{ ok: true } | { ok: false; reason: IncidentWriteRefusal }> {
  return db.transaction(async (tx) => {
    const { report, allowed } = await lockForWrite(tx, input);
    if (!report || !allowed) return { ok: false, reason: "not_found" } as const;
    if (report.status !== "draft") return { ok: false, reason: "filed" } as const;
    const { fields } = input;
    if (fields.diveSiteId) {
      const [site] = await tx
        .select({ id: diveSites.id })
        .from(diveSites)
        .where(and(eq(diveSites.id, fields.diveSiteId), eq(diveSites.shopId, input.shopId)))
        .limit(1);
      if (!site) return { ok: false, reason: "site_not_found" } as const;
    }
    await tx
      .update(incidentReports)
      .set({
        ...fields,
        // Once owners were alerted the kind stays missing diver; the database holds this too.
        kind: report.missingAlertRaisedAt !== null ? "missing_diver" : fields.kind,
        // Minutes only ever stand beside a "yes"; the database holds this too.
        oxygenMinutes: fields.oxygenGiven === true ? fields.oxygenMinutes : null,
        updatedAt: nowDate(),
      })
      .where(
        and(
          eq(incidentReports.id, input.reportId),
          eq(incidentReports.shopId, input.shopId),
          eq(incidentReports.status, "draft"),
        ),
      );
    return { ok: true } as const;
  });
}

/** File a draft, refused with what it still needs; never updated after. */
export async function fileIncidentReport(
  db: AppDb,
  input: WriteTarget & Senders,
): Promise<
  | { ok: true }
  | { ok: false; reason: Exclude<IncidentWriteRefusal, "incomplete"> }
  | { ok: false; reason: "incomplete"; gaps: IncidentFilingGap[] }
> {
  let missingDiver = false;
  const filed = await db.transaction(async (tx) => {
    const { report, allowed } = await lockForWrite(tx, input);
    if (!report || !allowed) return { ok: false, reason: "not_found" } as const;
    if (report.status !== "draft") return { ok: false, reason: "filed" } as const;
    const gaps = incidentFilingGaps(report);
    if (gaps.length > 0) return { ok: false, reason: "incomplete", gaps } as const;
    const now = nowDate();
    await tx
      .update(incidentReports)
      .set({
        status: "filed",
        filedAt: now,
        filedByPersonId: input.actorPersonId,
        updatedAt: now,
      })
      .where(
        and(
          eq(incidentReports.id, input.reportId),
          eq(incidentReports.shopId, input.shopId),
          eq(incidentReports.status, "draft"),
        ),
      );
    await recordTripActivity(tx, {
      shopId: input.shopId,
      tripId: report.tripId,
      actorPersonId: input.actorPersonId,
      entry: { code: "incident_report_filed" },
    });
    missingDiver = report.kind === "missing_diver";
    return { ok: true } as const;
  });
  // After commit: a failed send is retried each shop tick (H-20261016-missing-diver-report-alerts).
  if (filed.ok && missingDiver) {
    try {
      await sendMissingDiverAlerts(db, input);
    } catch {
      log("incident.missing_diver_alert_failed", "error", { reportId: input.reportId });
    }
  }
  return filed;
}

/** Add a dated, attributed addendum to a filed report. A draft is edited instead. */
export async function addIncidentAddendum(
  db: AppDb,
  input: WriteTarget & { body: string },
): Promise<{ ok: true } | { ok: false; reason: IncidentWriteRefusal }> {
  const body = input.body.trim();
  if (!body) return { ok: false, reason: "blank" };
  if (body.length > INCIDENT_TEXT_MAX) return { ok: false, reason: "too_long" };
  return db.transaction(async (tx) => {
    const { report, allowed } = await lockForWrite(tx, input);
    if (!report || !allowed) return { ok: false, reason: "not_found" } as const;
    if (report.status !== "filed") return { ok: false, reason: "draft" } as const;
    await tx.insert(incidentReportAddenda).values({
      shopId: input.shopId,
      reportId: input.reportId,
      body,
      authorPersonId: input.actorPersonId,
      createdAt: nowDate(),
    });
    await recordTripActivity(tx, {
      shopId: input.shopId,
      tripId: report.tripId,
      actorPersonId: input.actorPersonId,
      entry: { code: "incident_report_addendum_added" },
    });
    return { ok: true } as const;
  });
}

/**
 * Discard a draft: owners only, never filed (`incident_reports_only_a_draft_is_discarded`) or held. Soft delete,
 * kept until the seven-year prune; the trail names who.
 */
export async function discardIncidentDraft(
  db: AppDb,
  input: WriteTarget,
): Promise<{ ok: true } | { ok: false; reason: IncidentWriteRefusal }> {
  return db.transaction(async (tx) => {
    const { report, allowed, viewer } = await lockForWrite(tx, input);
    if (!report || !allowed || !viewer) return { ok: false, reason: "not_found" } as const;
    if (!mayDecideIncidentRecord(viewer)) return { ok: false, reason: "not_allowed" } as const;
    if (report.status !== "draft") return { ok: false, reason: "filed" } as const;
    if (report.legalHoldAt !== null) return { ok: false, reason: "held" } as const;
    // The owners were told about it: it stays on the record.
    if (report.missingAlertRaisedAt !== null) return { ok: false, reason: "alerted" } as const;
    await tx
      .update(incidentReports)
      .set({ deletedAt: nowDate(), deletedByPersonId: input.actorPersonId })
      .where(
        and(
          eq(incidentReports.id, input.reportId),
          eq(incidentReports.shopId, input.shopId),
          eq(incidentReports.status, "draft"),
          isNull(incidentReports.legalHoldAt),
          liveReport,
        ),
      );
    await recordTripActivity(tx, {
      shopId: input.shopId,
      tripId: report.tripId,
      actorPersonId: input.actorPersonId,
      entry: { code: "incident_draft_discarded" },
    });
    return { ok: true } as const;
  });
}

/** Set or release a legal hold, owners only; the prune skips held reports (`PRUNE_ARMS.incident_reports`). */
export async function setIncidentLegalHold(
  db: AppDb,
  input: WriteTarget & { held: boolean },
): Promise<{ ok: true } | { ok: false; reason: IncidentWriteRefusal }> {
  return db.transaction(async (tx) => {
    const { report, allowed, viewer } = await lockForWrite(tx, input);
    if (!report || !allowed || !viewer) return { ok: false, reason: "not_found" } as const;
    if (!mayDecideIncidentRecord(viewer)) return { ok: false, reason: "not_allowed" } as const;
    if ((report.legalHoldAt !== null) === input.held) return { ok: true } as const;
    await tx
      .update(incidentReports)
      .set({ legalHoldAt: input.held ? nowDate() : null })
      .where(
        and(
          eq(incidentReports.id, input.reportId),
          eq(incidentReports.shopId, input.shopId),
          liveReport,
        ),
      );
    await recordTripActivity(tx, {
      shopId: input.shopId,
      tripId: report.tripId,
      actorPersonId: input.actorPersonId,
      entry: { code: input.held ? "incident_legal_hold_set" : "incident_legal_hold_released" },
    });
    return { ok: true } as const;
  });
}

export type IncidentSubject =
  | { kind: "booking"; bookingId: string }
  | { kind: "staff"; personId: string }
  | { kind: "outsider"; name: string };

/** Name somebody in a draft: a seat on this departure, a staffer, or a name. Each once. */
export async function addIncidentPerson(
  db: AppDb,
  input: WriteTarget & { subject: IncidentSubject; involvement: IncidentInvolvement },
): Promise<{ ok: true } | { ok: false; reason: IncidentWriteRefusal }> {
  return db.transaction(async (tx) => {
    const { report, allowed } = await lockForWrite(tx, input);
    if (!report || !allowed) return { ok: false, reason: "not_found" } as const;
    if (report.status !== "draft") return { ok: false, reason: "filed" } as const;
    const { subject } = input;
    const row: {
      bookingId?: string;
      personId?: string;
      outsiderName?: string;
    } = {};
    if (subject.kind === "booking") {
      const [seat] = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(
            eq(bookings.id, subject.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.tripId, report.tripId),
          ),
        )
        .limit(1);
      if (!seat) return { ok: false, reason: "subject_not_found" } as const;
      row.bookingId = seat.id;
    } else if (subject.kind === "staff") {
      const roles = await loadActiveStaffRoles(tx, input.shopId, subject.personId);
      if (!isStaff(roles ?? undefined)) {
        return { ok: false, reason: "subject_not_found" } as const;
      }
      row.personId = subject.personId;
    } else {
      const name = subject.name.trim();
      if (!name) return { ok: false, reason: "blank" } as const;
      if (name.length > INCIDENT_SHORT_TEXT_MAX) return { ok: false, reason: "too_long" } as const;
      row.outsiderName = name;
    }
    const [existing] = await tx
      .select({ id: incidentReportPeople.id })
      .from(incidentReportPeople)
      .where(
        and(
          eq(incidentReportPeople.reportId, input.reportId),
          row.bookingId
            ? eq(incidentReportPeople.bookingId, row.bookingId)
            : row.personId
              ? eq(incidentReportPeople.personId, row.personId)
              : sql`lower(${incidentReportPeople.outsiderName}) = lower(${row.outsiderName ?? ""})`,
        ),
      )
      .limit(1);
    if (existing) return { ok: false, reason: "already_listed" } as const;
    await tx.insert(incidentReportPeople).values({
      shopId: input.shopId,
      reportId: input.reportId,
      involvement: input.involvement,
      ...row,
    });
    return { ok: true } as const;
  });
}

/** Take somebody off a draft's list. A filed report's list is fixed. */
export async function removeIncidentPerson(
  db: AppDb,
  input: WriteTarget & { rowId: string },
): Promise<{ ok: true } | { ok: false; reason: IncidentWriteRefusal }> {
  return db.transaction(async (tx) => {
    const { report, allowed } = await lockForWrite(tx, input);
    if (!report || !allowed) return { ok: false, reason: "not_found" } as const;
    if (report.status !== "draft") return { ok: false, reason: "filed" } as const;
    // A held draft keeps its people: taking someone off would also take away
    // the link that makes their erasure wait for the hold.
    if (report.legalHoldAt) return { ok: false, reason: "held" } as const;
    // The person the owners were told is missing stays on the report; the
    // foreign key on `missing_subject_row_id` refuses too.
    if (report.missingSubjectRowId === input.rowId) {
      return { ok: false, reason: "alerted" } as const;
    }
    await tx
      .delete(incidentReportPeople)
      .where(
        and(
          eq(incidentReportPeople.id, input.rowId),
          eq(incidentReportPeople.reportId, input.reportId),
          eq(incidentReportPeople.shopId, input.shopId),
        ),
      );
    return { ok: true } as const;
  });
}
