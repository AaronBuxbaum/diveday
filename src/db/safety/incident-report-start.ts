import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import { incidentReportPeople, incidentReports, trips } from "@/db/schema";
import { type IncidentKind, mayStartIncidentReport } from "@/lib/safety/incident-reports";
import { nowDate } from "@/lib/time/clock";
import { type IncidentWriteRefusal, loadIncidentViewer } from "./incident-report-access";

type StartedDraft = { ok: true; reportId: string } | { ok: false; reason: IncidentWriteRefusal };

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
export async function startGate(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; actorPersonId: string },
): Promise<IncidentWriteRefusal | null> {
  const [trip] = await tx
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (!trip) return "not_found";
  const viewer = await loadIncidentViewer(tx, {
    shopId: input.shopId,
    tripId: input.tripId,
    personId: input.actorPersonId,
  });
  return mayStartIncidentReport(viewer) ? null : "not_allowed";
}

/** A new, empty draft by this writer. */
export async function insertDraft(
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
  if (open) return { ok: true, reportId: open.id };
  const reportId = await insertDraft(tx, input);
  if (!reportId) return { ok: false, reason: "not_found" };
  return { ok: true, reportId };
}
