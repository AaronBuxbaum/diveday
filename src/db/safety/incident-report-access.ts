import { and, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import {
  incidentReports,
  includingRemoved,
  peopleWithRemoved,
  tripAssignments,
  trips,
} from "@/db/schema";
import type { NotificationProvider, SmsProvider } from "@/lib/messages/notifications";
import { type IncidentViewer, mayWriteIncidentReport } from "@/lib/safety/incident-reports";

/**
 * Incident reports (ADR 20261012-incident-reports): drafted, filed once, amended by dated addenda. Every function
 * re-checks live roles (personal and medical data); an unreadable report answers as a missing one. Never a gate.
 */

/** A report nobody has discarded: every live read carries this (ADR 20260820-every-delete-is-soft). */
export const liveReport = isNull(incidentReports.deletedAt);

/** Who started a report, read by name beside it. */
export const creators = alias(includingRemoved(peopleWithRemoved), "incident_creators");

/** The live roles and crew flag the rules in `src/lib/safety/incident-reports.ts` read. */
export async function loadIncidentViewer(
  db: DbExecutor,
  { shopId, tripId, personId }: { shopId: string; tripId: string; personId: string },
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

/** Which report a write is for: the shop, the departure it hangs off, and who is writing. */
export type WriteTarget = {
  shopId: string;
  reportId: string;
  tripId: string;
  actorPersonId: string;
};

export type Senders = { provider?: NotificationProvider; smsProvider?: SmsProvider };

/** The report locked for writing, read without the `trips` view (it outlives a deleted departure). */
export async function lockForWrite(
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
  const viewer = await loadIncidentViewer(db, {
    shopId,
    tripId: report.tripId,
    personId: actorPersonId,
  });
  return { report, allowed: mayWriteIncidentReport(viewer, report), viewer } as const;
}

/** Who filed a report, read by name beside it on the departure log. */
export const filers = alias(includingRemoved(peopleWithRemoved), "incident_filers");

/** Who deleted an unfiled draft, read by name on the departure log. */
export const deleters = alias(includingRemoved(peopleWithRemoved), "incident_deleters");
