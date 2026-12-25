import { and, asc, desc, eq, gte, isNotNull, isNull, or, sql } from "drizzle-orm";
import {
  type MissingDiverAllClearOutcome,
  sendMissingDiverAlerts,
  sendMissingDiverAllClear,
} from "@/db/boarding/missing-diver-alerts";
import {
  affectedSubjects,
  backAboard,
  type MissingSubject,
  standingNotBackAboardSince,
  subjectOnDeparture,
  subjectRollCallEvents,
} from "@/db/boarding/missing-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordTripActivity } from "@/db/platform/operations";
import { unshownOrder } from "@/db/platform/query-helpers";
import { incidentReportPeople, incidentReports } from "@/db/schema";
import { OFFLINE_EVENT_SKEW_MS } from "@/lib/boarding/offline-events";
import { log } from "@/lib/platform/log";
import {
  type IncidentReportStatus,
  mayReadIncidentReport,
  mayStartIncidentReport,
} from "@/lib/safety/incident-reports";
import { nowDate } from "@/lib/time/clock";
import {
  creators,
  filers,
  type IncidentWriteRefusal,
  liveReport,
  loadIncidentViewer,
  lockForWrite,
  type Senders,
  type WriteTarget,
} from "./incident-report-access";
import { insertDraft, startGate } from "./incident-report-start";

export type MissingDiverStart =
  | { ok: true; reportId: string }
  | { ok: false; reason: IncidentWriteRefusal | "not_missing" }
  /** Somebody else's open report already names them; who started it, nothing more. */
  | { ok: false; reason: "already_started"; startedByName: string }
  /** Somebody else's filed report already names them; who filed it, nothing more. */
  | { ok: false; reason: "already_filed"; filedByName: string };

/**
 * Start a missing diver report from a not-back-aboard row: one per disappearance. An existing one goes back to
 * its writer, an owner or a manager; anyone else is only told who has it. Otherwise a new Missing diver draft timed
 * at {@link standingNotBackAboardSince}. Advisory lock on (departure, person). `not_missing` for a stale tap.
 */
export async function startMissingDiverReport(
  db: AppDb,
  input: { shopId: string; tripId: string; subject: MissingSubject; actorPersonId: string },
): Promise<MissingDiverStart> {
  return db.transaction(async (tx): Promise<MissingDiverStart> => {
    const opened = await openMissingReport(tx, input);
    if (!opened.ok) return opened;
    if (opened.created) return { ok: true, reportId: opened.report.id };
    return reuseOrName(tx, input, opened.report);
  });
}

/** The one report for this disappearance, as `openMissingReport` finds it. */
type MissingReportRow = {
  id: string;
  status: IncidentReportStatus;
  createdByPersonId: string;
  createdByName: string;
  filedByName: string | null;
  missingAlertRaisedAt: Date | null;
  missingAlertSentAt: Date | null;
  /** The report's row naming this person as affected. */
  subjectRowId: string;
};

/** Shared half of `startMissingDiverReport` and `raiseMissingDiverAlert`: gate, mark, lock, the one report. */
async function openMissingReport(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; subject: MissingSubject; actorPersonId: string },
): Promise<
  | { ok: true; report: MissingReportRow; created: boolean }
  | { ok: false; reason: IncidentWriteRefusal | "not_missing" }
> {
  // Who may write first, so a refused caller learns nothing about the seat.
  const refused = await startGate(tx, input);
  if (refused) return { ok: false, reason: refused === "not_found" ? "not_allowed" : refused };
  if (!(await subjectOnDeparture(tx, input))) return { ok: false, reason: "not_missing" };
  const since = standingNotBackAboardSince(await subjectRollCallEvents(tx, input));
  if (!since) return { ok: false, reason: "not_missing" };
  const { subject } = input;
  const subjectId = subject.kind === "diver" ? subject.bookingId : subject.personId;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('incident_report_missing'), hashtext(${`${input.tripId}:${subjectId}`}))`,
  );
  const [open] = await tx
    .select({
      id: incidentReports.id,
      status: incidentReports.status,
      createdByPersonId: incidentReports.createdByPersonId,
      createdByName: creators.fullName,
      filedByName: filers.fullName,
      missingAlertRaisedAt: incidentReports.missingAlertRaisedAt,
      missingAlertSentAt: incidentReports.missingAlertSentAt,
      subjectRowId: incidentReportPeople.id,
    })
    .from(incidentReports)
    .innerJoin(creators, eq(creators.id, incidentReports.createdByPersonId))
    .leftJoin(filers, eq(filers.id, incidentReports.filedByPersonId))
    .innerJoin(incidentReportPeople, eq(incidentReportPeople.reportId, incidentReports.id))
    .where(
      and(
        eq(incidentReports.shopId, input.shopId),
        eq(incidentReports.tripId, input.tripId),
        eq(incidentReports.kind, "missing_diver"),
        isNull(incidentReports.deletedAt),
        // A found report is an earlier disappearance's.
        isNull(incidentReports.missingFoundAt),
        // This disappearance's, allowing for tablet clock skew.
        gte(incidentReports.createdAt, new Date(since.getTime() - OFFLINE_EVENT_SKEW_MS)),
        eq(incidentReportPeople.involvement, "affected"),
        subject.kind === "diver"
          ? eq(incidentReportPeople.bookingId, subject.bookingId)
          : eq(incidentReportPeople.personId, subject.personId),
      ),
    )
    .orderBy(...unshownOrder(asc(incidentReports.createdAt), asc(incidentReports.id)))
    .limit(1);
  if (open) return { ok: true, report: open, created: false };
  const reportId = await insertDraft(tx, input, { kind: "missing_diver", occurredAt: since });
  if (!reportId) return { ok: false, reason: "not_found" };
  const [row] = await tx
    .insert(incidentReportPeople)
    .values({
      shopId: input.shopId,
      reportId,
      involvement: "affected",
      ...(subject.kind === "diver"
        ? { bookingId: subject.bookingId }
        : { personId: subject.personId }),
    })
    .returning({ id: incidentReportPeople.id });
  if (!row) return { ok: false, reason: "not_found" };
  return {
    ok: true,
    created: true,
    report: {
      id: reportId,
      status: "draft",
      createdByPersonId: input.actorPersonId,
      createdByName: "",
      filedByName: null,
      missingAlertRaisedAt: null,
      missingAlertSentAt: null,
      subjectRowId: row.id,
    },
  };
}

/** An existing report: back to writer, owner or manager; anyone else is named who has it. */
async function reuseOrName(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; actorPersonId: string },
  open: MissingReportRow,
): Promise<MissingDiverStart> {
  const viewer = await loadIncidentViewer(tx, {
    shopId: input.shopId,
    tripId: input.tripId,
    personId: input.actorPersonId,
  });
  if (mayReadIncidentReport(viewer, open)) return { ok: true, reportId: open.id };
  if (open.status === "filed") {
    return { ok: false, reason: "already_filed", filedByName: open.filedByName ?? "" };
  }
  return { ok: false, reason: "already_started", startedByName: open.createdByName };
}

export type MissingDiverRaise =
  /** `told`: every owner's email went, so the screen never says "alerted" over a failed send. */
  | { ok: true; reportId: string | null; alreadyRaised: boolean; told: boolean }
  | { ok: false; reason: IncidentWriteRefusal | "not_missing" };

/**
 * Missing diver, alert owners now: starts the one report, stamps it raised, and alerts via `sendMissingDiverAlerts`
 * (H-20261016-missing-diver-report-alerts) once per report; a tap on an untold report retries. Missing again after
 * Found is a new report. No alert for a rehearsal, cancelled departure or demo shop.
 */
export async function raiseMissingDiverAlert(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    subject: MissingSubject;
    actorPersonId: string;
  } & Senders,
): Promise<MissingDiverRaise> {
  const raised = await db.transaction(
    async (tx): Promise<{ result: MissingDiverRaise; send: string | null }> => {
      const opened = await openMissingReport(tx, input);
      if (!opened.ok) return { result: opened, send: null };
      const { report } = opened;
      let alreadyRaised = report.status === "filed" || report.missingAlertRaisedAt !== null;
      if (!alreadyRaised) {
        const now = nowDate();
        const stamped = await tx
          .update(incidentReports)
          .set({
            missingAlertRaisedAt: now,
            missingAlertRaisedByPersonId: input.actorPersonId,
            missingSubjectRowId: report.subjectRowId,
            updatedAt: now,
          })
          .where(
            and(
              eq(incidentReports.id, report.id),
              eq(incidentReports.shopId, input.shopId),
              eq(incidentReports.status, "draft"),
              isNull(incidentReports.missingAlertRaisedAt),
              isNull(incidentReports.missingFoundAt),
              liveReport,
            ),
          )
          .returning({ id: incidentReports.id });
        alreadyRaised = stamped.length === 0;
        if (!alreadyRaised) {
          await recordTripActivity(tx, {
            shopId: input.shopId,
            tripId: input.tripId,
            actorPersonId: input.actorPersonId,
            entry: { code: "missing_diver_alert_raised" },
          });
        }
      }
      const reuse = opened.created
        ? { ok: true as const, reportId: report.id }
        : await reuseOrName(tx, input, report);
      return {
        result: {
          ok: true,
          reportId: reuse.ok ? reuse.reportId : null,
          alreadyRaised,
          told: report.missingAlertSentAt !== null,
        },
        // A first raise sends; so does a re-tap on a report nobody was told of.
        send: report.missingAlertSentAt === null ? report.id : null,
      };
    },
  );
  const { result } = raised;
  if (!result.ok || !raised.send) return result;
  // After the commit, as filing does: the send never undoes the raise, and a
  // failed send is given back for the next tap or the hourly pass.
  try {
    await sendMissingDiverAlerts(db, { ...input, reportId: raised.send });
  } catch {
    log("incident.missing_diver_alert_failed", "error", { tripId: input.tripId });
  }
  return { ...result, told: await ownersTold(db, input.shopId, raised.send) };
}

/** Whether every owner's email for this report's alert went (`missing_alert_sent_at`). */
async function ownersTold(db: DbExecutor, shopId: string, reportId: string): Promise<boolean> {
  const [row] = await db
    .select({ sentAt: incidentReports.missingAlertSentAt })
    .from(incidentReports)
    .where(and(eq(incidentReports.id, reportId), eq(incidentReports.shopId, shopId)))
    .limit(1);
  return row?.sentAt != null;
}

export type MissingDiverFound =
  /** `allClear` is what the all-clear really did on this tap ("skipped" when nobody was owed one). */
  | { ok: true; changed: boolean; allClear: MissingDiverAllClearOutcome | null }
  | { ok: false; reason: IncidentWriteRefusal | "not_alerted" | "still_missing" };

/**
 * The diver was found: an addendum and one email all-clear. Refused `still_missing` unless roll call has every
 * affected person back aboard. Any crew may mark it; recorded once.
 */
export async function markMissingDiverFound(
  db: AppDb,
  input: WriteTarget & Senders,
): Promise<MissingDiverFound> {
  const found = await db.transaction(async (tx): Promise<MissingDiverFound> => {
    const { report, allowed, viewer } = await lockForWrite(tx, input);
    if (!report || !viewer || !(allowed || mayStartIncidentReport(viewer))) {
      return { ok: false, reason: "not_found" };
    }
    if (report.kind !== "missing_diver") return { ok: false, reason: "not_alerted" };
    if (report.status !== "filed" && report.missingAlertRaisedAt === null) {
      return { ok: false, reason: "not_alerted" };
    }
    // Already found: no new stamp, but the tap retries any owner whose
    // all-clear failed.
    if (report.missingFoundAt !== null) return { ok: true, changed: false, allClear: null };
    const subjects = await affectedSubjects(tx, input.shopId, input.reportId);
    for (const subject of subjects) {
      const target = { shopId: input.shopId, tripId: report.tripId, subject };
      if (!backAboard(await subjectRollCallEvents(tx, target))) {
        return { ok: false, reason: "still_missing" };
      }
    }
    const now = nowDate();
    const stamped = await tx
      .update(incidentReports)
      .set({ missingFoundAt: now, missingFoundByPersonId: input.actorPersonId, updatedAt: now })
      .where(
        and(
          eq(incidentReports.id, input.reportId),
          eq(incidentReports.shopId, input.shopId),
          isNull(incidentReports.missingFoundAt),
        ),
      )
      .returning({ id: incidentReports.id });
    // The row lock above already serializes two taps; this says so twice.
    if (stamped.length === 0) return { ok: true, changed: false, allClear: null };
    await recordTripActivity(tx, {
      shopId: input.shopId,
      tripId: report.tripId,
      actorPersonId: input.actorPersonId,
      entry: { code: "missing_diver_found" },
    });
    return { ok: true, changed: true, allClear: null };
  });
  if (found.ok) {
    // What the all-clear really did, so the reply never claims more.
    let allClear: MissingDiverAllClearOutcome = "skipped";
    try {
      allClear = await sendMissingDiverAllClear(db, input);
    } catch {
      log("incident.missing_diver_all_clear_failed", "error", { reportId: input.reportId });
    }
    return { ...found, allClear };
  }
  return found;
}

/** Found from the roll-call row; `not_alerted` when no alerted report names them. */
export async function markMissingSubjectFound(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    subject: MissingSubject;
    actorPersonId: string;
  } & Senders,
): Promise<MissingDiverFound> {
  const open = (await openMissingAlerts(db, input.shopId, input.tripId)).find((row) =>
    input.subject.kind === "diver"
      ? row.bookingId === input.subject.bookingId
      : row.personId === input.subject.personId,
  );
  if (!open) return { ok: false, reason: "not_alerted" };
  return markMissingDiverFound(db, { ...input, reportId: open.reportId });
}

export type OpenMissingAlert = {
  reportId: string;
  bookingId: string | null;
  personId: string | null;
};

/** People with an alerted report not yet found, newest first, for the manifest's Found. */
export async function openMissingAlerts(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<OpenMissingAlert[]> {
  return db
    .select({
      reportId: incidentReports.id,
      bookingId: incidentReportPeople.bookingId,
      personId: incidentReportPeople.personId,
    })
    .from(incidentReports)
    .innerJoin(incidentReportPeople, eq(incidentReportPeople.reportId, incidentReports.id))
    .where(
      and(
        eq(incidentReports.shopId, shopId),
        eq(incidentReports.tripId, tripId),
        eq(incidentReports.kind, "missing_diver"),
        or(eq(incidentReports.status, "filed"), isNotNull(incidentReports.missingAlertRaisedAt)),
        isNull(incidentReports.missingFoundAt),
        liveReport,
        eq(incidentReportPeople.involvement, "affected"),
      ),
    )
    .orderBy(...unshownOrder(desc(incidentReports.createdAt), asc(incidentReports.id)));
}
