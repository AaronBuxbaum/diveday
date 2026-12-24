import type * as tables from "../incidents";
import type { TableFactsOf } from "./table-facts";

export const incidentsFacts = {
  incidentReports: {
    retention: "window",
    export: "file",
    people: {
      createdByPersonId: { kind: "actor", merge: "leave", why: "who started the incident report" },
      filedByPersonId: { kind: "actor", merge: "leave", why: "who filed the incident report" },
      deletedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who deleted the unfiled incident draft",
      },
      missingAlertRaisedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who alerted the owners from the roll call",
      },
      missingFoundByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who marked the missing person found",
      },
    },
  },
  incidentReportPeople: {
    retention: { outside: "cascades with its incident report, which has the window" },
    export: "file",
    // Staff named in an incident report; divers are named by booking (ADR 20261012-incident-reports).
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "keep",
        eraseWhy:
          "a staffer named in a report, the shop's liability record; a diver is named by seat, which the booking sweep reaches, and an outsider by the name `scrubIncidentReports` matches",
        export: "withheld",
        exportWhy:
          "a staffer named in an incident report, the shop's liability record; whether a diver's own report ships is a human decision (ADR 20261012-incident-reports)",
      },
    },
  },
  incidentReportAddenda: {
    retention: { outside: "cascades with its incident report, which has the window" },
    export: "file",
    people: {
      authorPersonId: { kind: "actor", merge: "leave", why: "who wrote the addendum" },
    },
  },
  incidentAlertRecipients: {
    retention: { outside: "cascades with its incident report, which has the window" },
    export: { foldedInto: "incident_reports.csv: who the alarm reached and who was cleared" },
    people: {
      personId: {
        kind: "crew",
        merge: "leave",
        why: "which owner's login the alarm went to, as it was then",
        erase: "keep",
        eraseWhy: "the shop's liability record of who was told; names nobody but by the person row",
        export: "withheld",
        exportWhy:
          "an owner told a diver was missing, in the shop's liability record; the shop's own bundle lists them",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
