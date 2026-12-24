import type * as tables from "../incidents";
import type { TableFactsOf } from "./table-facts";

export const incidentsFacts = {
  incidentReports: { retention: "window", export: "file" },
  incidentReportPeople: {
    retention: { outside: "cascades with its incident report, which has the window" },
    export: "file",
  },
  incidentReportAddenda: {
    retention: { outside: "cascades with its incident report, which has the window" },
    export: "file",
  },
  incidentAlertRecipients: {
    retention: { outside: "cascades with its incident report, which has the window" },
    export: { foldedInto: "incident_reports.csv: who the alarm reached and who was cleared" },
  },
} satisfies TableFactsOf<typeof tables>;
