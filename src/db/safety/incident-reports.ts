import {
  type AnyColumn,
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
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
import { queryAll, unshownOrder } from "@/db/platform/query-helpers";
import {
  bookings,
  diveSites,
  incidentReportAddenda,
  incidentReportPeople,
  incidentReports,
  includingDeleted,
  includingRemoved,
  people,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  trips,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { listDiveSites } from "@/db/sites/dive-sites";
import { notRehearsal } from "@/db/trips/trips-live";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { OFFLINE_EVENT_SKEW_MS } from "@/lib/boarding/offline-events";
import { seatName } from "@/lib/bookings/held-seat";
import type { NotificationProvider, SmsProvider } from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import {
  INCIDENT_SHORT_TEXT_MAX,
  INCIDENT_TEXT_MAX,
  type IncidentDraftFields,
  type IncidentFilingGap,
  type IncidentHandoverKind,
  type IncidentInvolvement,
  type IncidentKind,
  type IncidentReportStatus,
  type IncidentSeverity,
  type IncidentViewer,
  incidentFilingGaps,
  mayDecideIncidentRecord,
  mayReadIncidentReport,
  mayStartIncidentReport,
  mayWriteIncidentReport,
} from "@/lib/safety/incident-reports";
import { nowDate } from "@/lib/time/clock";

/**
 * Incident reports (ADR 20261012-incident-reports): drafted, filed once, amended by dated addenda. Every function
 * re-checks live roles (personal and medical data); an unreadable report answers as a missing one. Never a gate.
 */

/** A report nobody has discarded: every live read carries this (ADR 20260820-every-delete-is-soft). */
const liveReport = isNull(incidentReports.deletedAt);

/** Who started a report, read by name beside it. */
const creators = alias(includingRemoved(peopleWithRemoved), "incident_creators");

/** The live roles and crew flag the rules in `src/lib/safety/incident-reports.ts` read. */
async function loadIncidentViewer(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  personId: string,
): Promise<IncidentViewer> {
  const [roles, crew] = await queryAll(db, [
    () => loadActiveStaffRoles(db, shopId, personId),
    () =>
      db
        .select({ personId: tripAssignments.personId })
        .from(tripAssignments)
        .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
        .where(
          and(
            eq(tripAssignments.tripId, tripId),
            eq(tripAssignments.personId, personId),
            eq(trips.shopId, shopId),
          ),
        )
        .limit(1),
  ]);
  return { personId, roles, onCrew: crew.length > 0 };
}

export type { MissingSubject } from "@/db/boarding/missing-subject";

export type IncidentWriteRefusal =
  | "not_found"
  | "not_allowed"
  | "filed"
  | "draft"
  | "incomplete"
  | "site_not_found"
  | "subject_not_found"
  | "already_listed"
  | "blank"
  | "too_long"
  | "held"
  /** A draft whose missing-diver alert was raised: the owners were told, so it is kept. */
  | "alerted";

type StartedDraft =
  | { ok: true; reportId: string; reused: boolean }
  | { ok: false; reason: IncidentWriteRefusal };

/** Every answer a draft holds; a draft whose answers are all null says nothing yet. */
const DRAFT_ANSWER_COLUMNS = [
  incidentReports.occurredAt,
  incidentReports.diveSiteId,
  incidentReports.locationText,
  incidentReports.whatHappened,
  incidentReports.kind,
  incidentReports.severity,
  incidentReports.firstAidGiven,
  incidentReports.oxygenGiven,
  incidentReports.oxygenMinutes,
  incidentReports.emergencyServicesCalled,
  incidentReports.handoverKind,
  incidentReports.handoverDetail,
  incidentReports.handedOverAt,
  incidentReports.followUp,
] as const;

/**
 * Start a draft, or reopen this writer's untouched one on the departure (ADR 20261016-incident-drafts), so a double
 * tap is not a second report. Race-safe by an advisory lock on (departure, writer) (`incident-reports.postgres.test.ts`).
 */
export async function startIncidentReport(
  db: AppDb,
  input: { shopId: string; tripId: string; actorPersonId: string },
): Promise<StartedDraft> {
  return db.transaction((tx) => openUntouchedDraft(tx, input));
}

/** The live departure, and whether this person may start a report on it. */
async function startGate(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; actorPersonId: string },
): Promise<IncidentWriteRefusal | null> {
  const [trip] = await tx
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (!trip) return "not_found";
  const viewer = await loadIncidentViewer(tx, input.shopId, input.tripId, input.actorPersonId);
  return mayStartIncidentReport(viewer) ? null : "not_allowed";
}

/** A new, empty draft by this writer. */
async function insertDraft(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; actorPersonId: string },
  fields: { kind?: IncidentKind; occurredAt?: Date } = {},
): Promise<string | null> {
  const now = nowDate();
  const [row] = await tx
    .insert(incidentReports)
    .values({
      shopId: input.shopId,
      tripId: input.tripId,
      createdByPersonId: input.actorPersonId,
      createdAt: now,
      updatedAt: now,
      ...fields,
    })
    .returning({ id: incidentReports.id });
  return row?.id ?? null;
}

/** `startIncidentReport`'s body, inside the caller's transaction. */
async function openUntouchedDraft(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; actorPersonId: string },
): Promise<StartedDraft> {
  const refused = await startGate(tx, input);
  if (refused) return { ok: false, reason: refused };
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('incident_report_draft'), hashtext(${`${input.tripId}:${input.actorPersonId}`}))`,
  );
  const [open] = await tx
    .select({ id: incidentReports.id })
    .from(incidentReports)
    .where(
      and(
        eq(incidentReports.shopId, input.shopId),
        eq(incidentReports.tripId, input.tripId),
        eq(incidentReports.createdByPersonId, input.actorPersonId),
        eq(incidentReports.status, "draft"),
        isNull(incidentReports.deletedAt),
        ...DRAFT_ANSWER_COLUMNS.map((column) => isNull(column)),
        sql`not exists (select 1 from ${incidentReportPeople} where ${incidentReportPeople.reportId} = ${incidentReports.id})`,
      ),
    )
    .orderBy(...unshownOrder(asc(incidentReports.createdAt), asc(incidentReports.id)))
    .limit(1);
  if (open) return { ok: true, reportId: open.id, reused: true };
  const reportId = await insertDraft(tx, input);
  if (!reportId) return { ok: false, reason: "not_found" };
  return { ok: true, reportId, reused: false };
}

export type MissingDiverStart =
  | { ok: true; reportId: string; reused: boolean }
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
    if (opened.created) return { ok: true, reportId: opened.report.id, reused: false };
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
  const filers = alias(includingRemoved(peopleWithRemoved), "incident_missing_filers");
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
  const viewer = await loadIncidentViewer(tx, input.shopId, input.tripId, input.actorPersonId);
  if (mayReadIncidentReport(viewer, open)) return { ok: true, reportId: open.id, reused: true };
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

/** Whether this person may start a report here; the write re-checks. */
export async function mayStartTripIncidentReport(
  db: DbExecutor,
  { shopId, tripId, personId }: { shopId: string; tripId: string; personId: string },
): Promise<boolean> {
  return mayStartIncidentReport(await loadIncidentViewer(db, shopId, tripId, personId));
}

/** Which report a write is for: the shop, the departure it hangs off, and who is writing. */
type WriteTarget = { shopId: string; reportId: string; tripId: string; actorPersonId: string };
type Senders = { provider?: NotificationProvider; smsProvider?: SmsProvider };

/** The report locked for writing, read without the `trips` view (it outlives a deleted departure). */
async function lockForWrite(
  db: DbExecutor,
  { shopId, reportId, tripId, actorPersonId }: WriteTarget,
) {
  const [report] = await db
    .select({
      id: incidentReports.id,
      tripId: incidentReports.tripId,
      status: incidentReports.status,
      createdByPersonId: incidentReports.createdByPersonId,
      occurredAt: incidentReports.occurredAt,
      diveSiteId: incidentReports.diveSiteId,
      locationText: incidentReports.locationText,
      whatHappened: incidentReports.whatHappened,
      kind: incidentReports.kind,
      severity: incidentReports.severity,
      firstAidGiven: incidentReports.firstAidGiven,
      oxygenGiven: incidentReports.oxygenGiven,
      oxygenMinutes: incidentReports.oxygenMinutes,
      emergencyServicesCalled: incidentReports.emergencyServicesCalled,
      handoverKind: incidentReports.handoverKind,
      handoverDetail: incidentReports.handoverDetail,
      handedOverAt: incidentReports.handedOverAt,
      followUp: incidentReports.followUp,
      legalHoldAt: incidentReports.legalHoldAt,
      missingAlertRaisedAt: incidentReports.missingAlertRaisedAt,
      missingFoundAt: incidentReports.missingFoundAt,
      missingSubjectRowId: incidentReports.missingSubjectRowId,
    })
    .from(incidentReports)
    // A discarded draft is gone to every write, as a report that never existed.
    .where(and(eq(incidentReports.id, reportId), eq(incidentReports.shopId, shopId), liveReport))
    .limit(1)
    .for("update");
  // A report reached under another departure's address is not this report.
  if (!report || report.tripId !== tripId) {
    return { report: null, allowed: false, viewer: null } as const;
  }
  const viewer = await loadIncidentViewer(db, shopId, report.tripId, actorPersonId);
  return { report, allowed: mayWriteIncidentReport(viewer, report), viewer } as const;
}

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
  // After commit: a failed send is retried hourly (H-20261016-missing-diver-report-alerts).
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
      if (!roles || roles.every((role) => role === "diver")) {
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

export type IncidentPersonLine = {
  id: string;
  kind: "booking" | "staff" | "outsider";
  name: string;
  involvement: IncidentInvolvement;
};

export type IncidentReportView = {
  id: string;
  tripId: string;
  tripTitle: string;
  tripStartsAt: Date;
  status: IncidentReportStatus;
  fields: IncidentDraftFields;
  diveSiteName: string | null;
  createdByPersonId: string;
  createdByName: string;
  createdAt: Date;
  filedAt: Date | null;
  filedByName: string | null;
  people: IncidentPersonLine[];
  addenda: { id: string; body: string; authorName: string; createdAt: Date }[];
  /** Whether this viewer may edit the draft or add an addendum. */
  mayWrite: boolean;
  /** Whether an owner has put a legal hold on it (retention skips it). */
  legalHold: boolean;
  /** Whether this viewer may discard the draft or set or release the hold: owners. */
  mayDecide: boolean;
  /** When every owner was emailed (null until then), and when and by whom the diver was found. */
  ownersAlert: {
    sentAt: Date | null;
    foundAt: Date | null;
    foundByName: string | null;
    /** The all-clear after Found: sent, partial, or none (demo, no origin). Null before Found. */
    allClear: { state: "sent"; sentAt: Date } | { state: "partial" | "none" } | null;
  } | null;
};

/** One readable report, or null for foreign, missing or unreadable alike. */
export async function getIncidentReport(
  db: DbExecutor,
  {
    shopId,
    reportId,
    viewerPersonId,
  }: { shopId: string; reportId: string; viewerPersonId: string },
): Promise<IncidentReportView | null> {
  const filers = alias(includingRemoved(peopleWithRemoved), "incident_filers");
  const finders = alias(includingRemoved(peopleWithRemoved), "incident_finders");
  const [row] = await db
    .select({
      report: incidentReports,
      tripTitle: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
      siteName: diveSites.name,
      createdByName: creators.fullName,
      filedByName: filers.fullName,
      foundByName: finders.fullName,
    })
    .from(incidentReports)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, incidentReports.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .innerJoin(creators, eq(creators.id, incidentReports.createdByPersonId))
    .leftJoin(filers, eq(filers.id, incidentReports.filedByPersonId))
    .leftJoin(finders, eq(finders.id, incidentReports.missingFoundByPersonId))
    .leftJoin(diveSites, eq(diveSites.id, incidentReports.diveSiteId))
    .where(and(eq(incidentReports.id, reportId), eq(incidentReports.shopId, shopId), liveReport))
    .limit(1);
  if (!row) return null;
  const viewer = await loadIncidentViewer(db, shopId, row.report.tripId, viewerPersonId);
  if (!mayReadIncidentReport(viewer, row.report)) return null;

  const seatPeople = alias(includingRemoved(peopleWithRemoved), "incident_seat_people");
  const authors = alias(includingRemoved(peopleWithRemoved), "incident_addendum_authors");
  const [personRows, addendumRows] = await queryAll(db, [
    () =>
      db
        .select({
          id: incidentReportPeople.id,
          bookingId: incidentReportPeople.bookingId,
          personId: incidentReportPeople.personId,
          outsiderName: incidentReportPeople.outsiderName,
          involvement: incidentReportPeople.involvement,
          seatName: seatPeople.fullName,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
          identityBookedAs: bookings.identityBookedAs,
          staffName: peopleWithRemoved.fullName,
        })
        .from(incidentReportPeople)
        .leftJoin(bookings, eq(bookings.id, incidentReportPeople.bookingId))
        .leftJoin(seatPeople, eq(seatPeople.id, bookings.personId))
        .leftJoin(
          includingRemoved(peopleWithRemoved),
          eq(peopleWithRemoved.id, incidentReportPeople.personId),
        )
        .where(
          and(eq(incidentReportPeople.reportId, reportId), eq(incidentReportPeople.shopId, shopId)),
        )
        // Affected first, then witnesses, then responders (the enum's order), by
        // name within each: the order an insurer reads a list of people in.
        .orderBy(
          asc(incidentReportPeople.involvement),
          sql`coalesce(${heldSeatName(seatPeople.fullName)}, ${peopleWithRemoved.fullName}, ${incidentReportPeople.outsiderName})`,
          asc(incidentReportPeople.id),
        ),
    () =>
      db
        .select({
          id: incidentReportAddenda.id,
          body: incidentReportAddenda.body,
          createdAt: incidentReportAddenda.createdAt,
          authorName: authors.fullName,
        })
        .from(incidentReportAddenda)
        .innerJoin(authors, eq(authors.id, incidentReportAddenda.authorPersonId))
        .where(
          and(
            eq(incidentReportAddenda.reportId, reportId),
            eq(incidentReportAddenda.shopId, shopId),
          ),
        )
        // Oldest first; the writer and the words settle notes written in one instant.
        .orderBy(
          asc(incidentReportAddenda.createdAt),
          asc(authors.fullName),
          asc(incidentReportAddenda.body),
          asc(incidentReportAddenda.id),
        ),
  ]);

  const { report } = row;
  return {
    id: report.id,
    tripId: report.tripId,
    tripTitle: row.tripTitle,
    tripStartsAt: row.tripStartsAt,
    status: report.status,
    fields: {
      occurredAt: report.occurredAt,
      diveSiteId: report.diveSiteId,
      locationText: report.locationText,
      whatHappened: report.whatHappened,
      kind: report.kind,
      severity: report.severity,
      firstAidGiven: report.firstAidGiven,
      oxygenGiven: report.oxygenGiven,
      oxygenMinutes: report.oxygenMinutes,
      emergencyServicesCalled: report.emergencyServicesCalled,
      handoverKind: report.handoverKind as IncidentHandoverKind | null,
      handoverDetail: report.handoverDetail,
      handedOverAt: report.handedOverAt,
      followUp: report.followUp,
    },
    diveSiteName: row.siteName,
    createdByPersonId: report.createdByPersonId,
    createdByName: row.createdByName,
    createdAt: report.createdAt,
    filedAt: report.filedAt,
    filedByName: row.filedByName,
    people: personRows.map((person) => ({
      id: person.id,
      kind: person.bookingId ? "booking" : person.personId ? "staff" : "outsider",
      // A held seat by the name it was booked as: the person it
      // was matched to may be somebody else.
      name:
        (person.seatName !== null ? seatName(person.seatName, person) : null) ??
        person.staffName ??
        person.outsiderName ??
        "",
      involvement: person.involvement,
    })),
    addenda: addendumRows,
    mayWrite: mayWriteIncidentReport(viewer, report),
    legalHold: report.legalHoldAt !== null,
    mayDecide: mayDecideIncidentRecord(viewer),
    ownersAlert:
      report.kind === "missing_diver" &&
      (report.status === "filed" || report.missingAlertRaisedAt !== null)
        ? {
            sentAt: report.missingAlertSentAt,
            foundAt: report.missingFoundAt,
            foundByName: report.missingFoundAt ? (row.foundByName ?? null) : null,
            allClear: !report.missingFoundAt
              ? null
              : report.missingAllClearSentAt
                ? { state: "sent", sentAt: report.missingAllClearSentAt }
                : { state: report.missingAllClearClaimedAt ? "partial" : "none" },
          }
        : null,
  };
}

export type IncidentReportLine = {
  id: string;
  tripId: string;
  tripTitle: string;
  status: IncidentReportStatus;
  /** When it happened, or when the draft was started if it does not say yet. */
  at: Date;
  occurredAt: Date | null;
  /** What kind of incident, and how serious; null on a draft that does not say yet. */
  kind: IncidentKind | null;
  severity: IncidentSeverity | null;
  createdByName: string;
};

const LINE_FIELDS = {
  id: incidentReports.id,
  tripId: incidentReports.tripId,
  tripTitle: tripsWithDeleted.title,
  status: incidentReports.status,
  occurredAt: incidentReports.occurredAt,
  kind: incidentReports.kind,
  severity: incidentReports.severity,
  createdAt: incidentReports.createdAt,
  createdByName: creators.fullName,
};

function toLine(row: {
  id: string;
  tripId: string;
  tripTitle: string;
  status: IncidentReportStatus;
  occurredAt: Date | null;
  kind: IncidentKind | null;
  severity: IncidentSeverity | null;
  createdAt: Date;
  createdByName: string;
}): IncidentReportLine {
  return {
    id: row.id,
    tripId: row.tripId,
    tripTitle: row.tripTitle,
    status: row.status,
    at: row.occurredAt ?? row.createdAt,
    occurredAt: row.occurredAt,
    kind: row.kind,
    severity: row.severity,
    createdByName: row.createdByName,
  };
}

/** A departure's reports this viewer may see, and whether they may start one. */
export async function listTripIncidentReports(
  db: DbExecutor,
  { shopId, tripId, viewerPersonId }: { shopId: string; tripId: string; viewerPersonId: string },
): Promise<{ mayStart: boolean; reports: IncidentReportLine[] }> {
  const viewer = await loadIncidentViewer(db, shopId, tripId, viewerPersonId);
  if (viewer.roles === null) return { mayStart: false, reports: [] };
  const seesAll = mayReadIncidentReport(viewer, { createdByPersonId: "" });
  const rows = await db
    .select(LINE_FIELDS)
    .from(incidentReports)
    .innerJoin(
      tripsWithDeleted,
      and(isNull(tripsWithDeleted.deletedAt), eq(tripsWithDeleted.id, incidentReports.tripId)),
    )
    .innerJoin(creators, eq(creators.id, incidentReports.createdByPersonId))
    .where(
      and(
        eq(incidentReports.shopId, shopId),
        eq(incidentReports.tripId, tripId),
        liveReport,
        seesAll ? undefined : eq(incidentReports.createdByPersonId, viewerPersonId),
      ),
    )
    .orderBy(desc(incidentReports.createdAt), asc(creators.fullName), desc(incidentReports.id));
  return { mayStart: mayStartIncidentReport(viewer), reports: rows.map(toLine) };
}

/** One unfiled draft, as Today's line names it: who started it and when. */
export type UnfiledIncidentDraft = {
  id: string;
  tripId: string;
  createdAt: Date;
  createdByName: string;
};

/** Every unfiled draft, oldest first, for owners and managers on Today (insurer windows run). */
export async function listUnfiledIncidentDrafts(
  db: DbExecutor,
  shopId: string,
  viewerPersonId: string,
): Promise<UnfiledIncidentDraft[]> {
  const roles = await loadActiveStaffRoles(db, shopId, viewerPersonId);
  if (
    !mayReadIncidentReport(
      { personId: viewerPersonId, roles, onCrew: false },
      { createdByPersonId: "" },
    )
  ) {
    return [];
  }
  return db
    .select({
      id: incidentReports.id,
      tripId: incidentReports.tripId,
      createdAt: incidentReports.createdAt,
      createdByName: creators.fullName,
    })
    .from(incidentReports)
    .innerJoin(creators, eq(creators.id, incidentReports.createdByPersonId))
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, incidentReports.tripId), notRehearsal(tripsWithDeleted)),
    )
    .where(
      and(
        eq(incidentReports.shopId, shopId),
        eq(incidentReports.status, "draft"),
        isNull(incidentReports.deletedAt),
      ),
    )
    .orderBy(asc(incidentReports.createdAt), asc(creators.fullName), asc(incidentReports.id));
}

/** Who filed a report, read by name beside it on the departure log. */
const filers = alias(includingRemoved(peopleWithRemoved), "incident_filers");
/** Who deleted an unfiled draft, read by name on the departure log. */
const deleters = alias(includingRemoved(peopleWithRemoved), "incident_deleters");

/** One report as the departure log lists it: where it stands, never what it says. */
export type DepartureLogIncidentReport = {
  reportId: string;
  status: IncidentReportStatus;
  kind: IncidentKind | null;
  severity: IncidentSeverity | null;
  filedAt: Date | null;
  filedByName: string | null;
  addendaCount: number;
  createdAt: Date;
  createdByName: string;
  /** A draft deleted unfiled, and by whom; null on every other report. */
  deletedAt: Date | null;
  deletedByName: string | null;
};

/** A departure's reports for its log, metadata only, owners and managers only. */
export async function listDepartureLogIncidentReports(
  db: DbExecutor,
  { shopId, tripId, viewerPersonId }: { shopId: string; tripId: string; viewerPersonId: string },
): Promise<DepartureLogIncidentReport[] | null> {
  const roles = await loadActiveStaffRoles(db, shopId, viewerPersonId);
  if (
    !mayReadIncidentReport(
      { personId: viewerPersonId, roles, onCrew: false },
      { createdByPersonId: "" },
    )
  ) {
    // Null, never an empty list: a log built for someone who may not read the
    // list must fail, not say the departure has no reports.
    return null;
  }
  return db
    .select({
      reportId: incidentReports.id,
      status: incidentReports.status,
      kind: incidentReports.kind,
      severity: incidentReports.severity,
      filedAt: incidentReports.filedAt,
      filedByName: filers.fullName,
      addendaCount: sql<number>`(
        select count(*)::int from ${incidentReportAddenda}
        where ${incidentReportAddenda.reportId} = ${incidentReports.id}
      )`,
      createdAt: incidentReports.createdAt,
      createdByName: creators.fullName,
      deletedAt: incidentReports.deletedAt,
      deletedByName: deleters.fullName,
    })
    .from(incidentReports)
    .innerJoin(creators, eq(creators.id, incidentReports.createdByPersonId))
    .leftJoin(filers, eq(filers.id, incidentReports.filedByPersonId))
    .leftJoin(deleters, eq(deleters.id, incidentReports.deletedByPersonId))
    .where(and(eq(incidentReports.shopId, shopId), eq(incidentReports.tripId, tripId)))
    .orderBy(asc(incidentReports.createdAt), asc(creators.fullName), asc(incidentReports.id));
}

/** Reports in `[from, to)` (drafts by start time), owners and managers only. */
export async function listShopIncidentReports(
  db: DbExecutor,
  shopId: string,
  viewerPersonId: string,
  from: Date,
  to: Date,
): Promise<IncidentReportLine[]> {
  const roles = await loadActiveStaffRoles(db, shopId, viewerPersonId);
  if (
    !mayReadIncidentReport(
      { personId: viewerPersonId, roles, onCrew: false },
      {
        createdByPersonId: "",
      },
    )
  ) {
    return [];
  }
  const at = sql`coalesce(${incidentReports.occurredAt}, ${incidentReports.createdAt})`;
  const rows = await db
    .select(LINE_FIELDS)
    .from(incidentReports)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, incidentReports.tripId))
    .innerJoin(creators, eq(creators.id, incidentReports.createdByPersonId))
    .where(and(eq(incidentReports.shopId, shopId), liveReport, gte(at, from), lt(at, to)))
    .orderBy(desc(at), desc(incidentReports.id));
  return rows.map(toLine);
}

/** A seat's name in SQL: a held seat's booked name. */
function heldSeatName(fullName: AnyColumn) {
  return sql<string>`case when ${bookings.identityUnconfirmedAt} is not null then coalesce(nullif(btrim(${bookings.identityBookedAs}), ''), ${fullName}) else ${fullName} end`;
}

/** The bookings on a departure a draft may name, with the diver's name, a held seat's as booked. */
export async function listIncidentSeatChoices(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<{ bookingId: string; name: string }[]> {
  const name = heldSeatName(peopleWithRemoved.fullName);
  return db
    .select({ bookingId: bookings.id, name })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, tripId), seatNotCancelled))
    .orderBy(asc(name), asc(bookings.id));
}

/** The departure's crew, first, for naming a staffer; then nobody else is offered. */
async function listIncidentCrewChoices(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<{ personId: string; name: string }[]> {
  return db
    .select({ personId: peopleWithRemoved.id, name: peopleWithRemoved.fullName })
    .from(tripAssignments)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .where(and(eq(tripAssignments.tripId, tripId), eq(peopleWithRemoved.shopId, shopId)))
    .orderBy(asc(peopleWithRemoved.fullName), asc(peopleWithRemoved.id));
}

/** Active staff not on this crew, for naming someone ashore. */
async function listIncidentShopStaffChoices(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<{ personId: string; name: string }[]> {
  const crew = await listIncidentCrewChoices(db, shopId, tripId);
  const onCrew = new Set(crew.map((member) => member.personId));
  const rows = await db
    .selectDistinct({ personId: people.id, name: people.fullName })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .innerJoin(userAccounts, eq(userAccounts.personId, people.id))
    .where(
      and(
        eq(people.shopId, shopId),
        inArray(personRoles.role, [...STAFF_ROLES]),
        eq(userAccounts.status, "active"),
      ),
    )
    .orderBy(asc(people.fullName), asc(people.id));
  return rows.filter((row) => !onCrew.has(row.personId));
}

/** One report's page and, for a writable draft, its pickers; null when unreadable or not on `tripId`. */
export async function getIncidentReportPage(
  db: AppDb,
  {
    shopId,
    tripId,
    reportId,
    personId,
  }: { shopId: string; tripId: string; reportId: string; personId: string },
) {
  const report = await getIncidentReport(db, { shopId, reportId, viewerPersonId: personId });
  if (!report || report.tripId !== tripId) return null;
  const editing = report.status === "draft" && report.mayWrite;
  const [siteList, seats, crew, shopStaff] = editing
    ? await Promise.all([
        listDiveSites(db, shopId),
        listIncidentSeatChoices(db, shopId, tripId),
        listIncidentCrewChoices(db, shopId, tripId),
        listIncidentShopStaffChoices(db, shopId, tripId),
      ])
    : [[], [], [], []];
  return { report, editing, choices: { diveSites: siteList, seats, crew, shopStaff } };
}
