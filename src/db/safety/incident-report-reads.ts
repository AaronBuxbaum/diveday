import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import type { AppDb, DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { asInteger } from "@/db/platform/sql-values";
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
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { listDiveSites } from "@/db/sites/dive-sites";
import { notRehearsal } from "@/db/trips/trips-live";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { seatName } from "@/lib/bookings/held-seat";
import {
  type IncidentDraftFields,
  type IncidentInvolvement,
  type IncidentKind,
  type IncidentReportStatus,
  type IncidentSeverity,
  mayDecideIncidentRecord,
  mayReadIncidentReport,
  mayStartIncidentReport,
  mayWriteIncidentReport,
} from "@/lib/safety/incident-reports";
import { heldSeatName } from "./held-seat-name";
import {
  creators,
  deleters,
  filers,
  liveReport,
  loadIncidentViewer,
} from "./incident-report-access";

/** Whether this person may start a report here; the write re-checks. */
export async function mayStartTripIncidentReport(
  db: DbExecutor,
  { shopId, tripId, personId }: { shopId: string; tripId: string; personId: string },
): Promise<boolean> {
  return mayStartIncidentReport(await loadIncidentViewer(db, { shopId, tripId, personId }));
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
  const viewer = await loadIncidentViewer(db, {
    shopId,
    tripId: row.report.tripId,
    personId: viewerPersonId,
  });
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
      handoverKind: report.handoverKind,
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
  const viewer = await loadIncidentViewer(db, { shopId, tripId, personId: viewerPersonId });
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
      addendaCount: sql`(
        select count(*)::int from ${incidentReportAddenda}
        where ${incidentReportAddenda.reportId} = ${incidentReports.id}
      )`.mapWith(asInteger),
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
