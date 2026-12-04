import Link from "next/link";
import { sectionCardClass } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { INCIDENT_KIND_KEYS, INCIDENT_SEVERITY_KEYS } from "@/i18n/incident-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { IncidentLogReport } from "@/lib/safety/incident-export";
import { formatDateTimeTz } from "@/lib/time/format";

/**
 * **The departure's incident reports, at the end of its log** (safety sheet
 * 2026-10-15, item 5). A list and a link, never a report's contents: kind,
 * severity, when it was filed and by whom, and how many later notes it has.
 * An unfiled draft says so and who started it, because a log handed to an
 * insurer that is silent about a report the shop holds reads as no report.
 * Only an owner reaches this page, and an owner may read every report, so the
 * list widens nobody's view.
 */
export function IncidentReportsSection({
  reports,
  reportHref,
  t,
  locale,
  timeZone,
}: {
  reports: readonly IncidentLogReport[];
  reportHref: (reportId: string) => string;
  t: StaffTranslator;
  locale: string;
  timeZone: string;
}) {
  return (
    <section aria-labelledby="incident-reports-heading">
      <h2 id="incident-reports-heading" className={SECTION_TITLE_CLASS}>
        {t("incidentExport.reportsHeading")}
      </h2>
      <p className="mt-1 max-w-prose text-sm text-muted">
        {t("incidentExport.reportsDescription")}
      </p>
      {reports.length === 0 ? (
        <p className="mt-3 text-sm font-semibold">{t("incidentExport.reportsEmpty")}</p>
      ) : (
        <ol
          className={sectionCardClass({
            padding: "none",
            className: "mt-3 divide-y divide-border",
          })}
        >
          {reports.map((report) => (
            <li
              key={report.reportId}
              className="break-inside-avoid flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-2.5 text-sm"
            >
              {/* A deleted draft has no page to open (ADR
                  20261016-incident-drafts): it is listed, by whom and when. */}
              {report.deletedAt ? (
                <span className="font-semibold">{reportTitle(report, t)}</span>
              ) : (
                <Link href={reportHref(report.reportId)} className="font-semibold hover:underline">
                  {reportTitle(report, t)}
                </Link>
              )}
              <span className="text-muted">
                {report.deletedAt
                  ? t("incidentExport.reportDeleted", {
                      creator: report.createdByName,
                      name: report.deletedByName ?? "",
                      date: formatDateTimeTz(new Date(report.deletedAt), locale, timeZone),
                    })
                  : report.status === "filed" && report.filedAt
                    ? t("incidentExport.reportFiled", {
                        date: formatDateTimeTz(new Date(report.filedAt), locale, timeZone),
                        name: report.filedByName ?? "",
                      })
                    : t("incidentExport.reportDraft", {
                        name: report.createdByName,
                        date: formatDateTimeTz(new Date(report.createdAt), locale, timeZone),
                      })}
              </span>
              {report.status === "filed" ? (
                <span className="text-muted">
                  {t("incidentExport.reportAddenda", { count: report.addendaCount })}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** A report's kind and severity, or that neither is stated yet. */
function reportTitle(report: IncidentLogReport, t: StaffTranslator): string {
  return (
    [
      report.kind ? t(INCIDENT_KIND_KEYS[report.kind]) : null,
      report.severity ? t(INCIDENT_SEVERITY_KEYS[report.severity]) : null,
    ]
      .filter(Boolean)
      .join(" — ") || t("incidentExport.reportUnsorted")
  );
}
