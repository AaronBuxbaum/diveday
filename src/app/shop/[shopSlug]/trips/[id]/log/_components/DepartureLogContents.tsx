import type { ReactNode } from "react";
import { AGENCY_KEYS } from "@/app/shop/[shopSlug]/divers/[personId]/_components/shared";
import { ShopStat } from "@/components/ShopPageHeader";
import { sectionCardClass } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { rollCallCheckpointText } from "@/i18n/manifest-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import { keysOf } from "@/lib/platform/typed-record";
import type { IncidentExportDocument } from "@/lib/safety/incident-export-document";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { BoatAtDeparture } from "./BoatAtDeparture";
import { CertificationEvidence } from "./CertificationEvidence";
import { CrewAtDeparture } from "./CrewAtDeparture";
import { DepartureLogHeader } from "./DepartureLogHeader";
import { DepartureLogClosing, DepartureLogFooter } from "./DepartureLogPaper";
import { DepartureRoster } from "./DepartureRoster";
import { ExecutedDivesTable } from "./ExecutedDivesTable";
import { IncidentReportsSection } from "./IncidentReportsSection";
import { incidentSummaryRows } from "./incident-summary";
import { PreDepartureRecord } from "./PreDepartureRecord";
import { rollCallCheckpointClass } from "./roll-call-columns";
import { NoRollCallNote, RosterIntro, TimelineGroups } from "./TimelineEntryText";
import { WaiverLine, waiverHeaderText } from "./WaiverLine";
import { matchesWaiverHeader, sharedWaiverHeader } from "./waiver-evidence";

type LogSection = {
  doc: IncidentExportDocument;
  /** The page's own instant formatter, in the shop's zone. */
  dateTime: (isoString: string) => string;
  t: StaffTranslator;
};

// Section rhythm is the wrapper's, one `space-y-6`, and no section hangs a
// margin of its own (docs/design/forms-and-controls.md): they used to step
// `mt-7`, `mt-8`, `mt-10`, three gaps where the page has one.
export function DepartureLogContents({
  doc,
  crewPhotos,
  awayWorkingLog,
  reportHref,
  dateTime,
  locale,
  t,
}: LogSection & {
  crewPhotos: readonly (string | null)[];
  awayWorkingLog: ReactNode;
  reportHref: (reportId: string) => string;
  locale: string;
}) {
  const checkpointText = (checkpoint: RollCallCheckpoint) => rollCallCheckpointText(t, checkpoint);
  // A checkpoint column takes a share of the sheet (`roll-call-columns.ts`), so fixed layout stops
  // splitting a roll-call table into equal columns: "Awaiting roll call" would have as much room
  // as a buddy team.
  const checkpointClass = rollCallCheckpointClass(doc.meta.checkpoints.length);
  // The trail's names join in the reader's own locale, never a hard-coded ", ".
  const memberList = cachedListFormat(locale, { type: "conjunction" });
  const summary = incidentSummaryRows(t, doc.departureSummary);
  return (
    <div data-departure-log className="space-y-6">
      <DepartureLogHeader doc={doc} locale={locale} t={t} />

      <section aria-labelledby="incident-summary-heading">
        <h2 id="incident-summary-heading" className={SECTION_TITLE_CLASS}>
          {t("incidentExport.summaryHeading")}
        </h2>
        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {summary.map(([label, value, detail]) => (
            <ShopStat key={label} definition label={label} value={value} detail={detail} />
          ))}
        </dl>
      </section>

      <section aria-labelledby="incident-roster-heading">
        <h2 id="incident-roster-heading" className={SECTION_TITLE_CLASS}>
          {t("incidentExport.rosterHeading")}
        </h2>
        <RosterIntro turnedAway={doc.turnedAway} t={t} />
        <DepartureRoster
          doc={doc}
          t={t}
          dateTime={dateTime}
          checkpointText={checkpointText}
          memberList={memberList}
          checkpointClass={checkpointClass}
        />
      </section>

      <CrewAtDeparture
        doc={doc}
        crewPhotos={crewPhotos}
        t={t}
        dateTime={dateTime}
        checkpointText={checkpointText}
        checkpointClass={checkpointClass}
      >
        {awayWorkingLog}
      </CrewAtDeparture>

      <section aria-labelledby="incident-checklist-heading">
        <h2 id="incident-checklist-heading" className={SECTION_TITLE_CLASS}>
          {t("incidentExport.checklistHeading")}
        </h2>
        <PreDepartureRecord
          checks={doc.preDepartureCheck}
          snags={doc.sailedWithSnags}
          t={t}
          dateTime={dateTime}
        />
      </section>

      <BoatAtDeparture doc={doc} locale={locale} dateTime={dateTime} t={t} />
      <DiverEvidence doc={doc} dateTime={dateTime} t={t} />

      <DivesAsRun doc={doc} locale={locale} t={t} />

      <section aria-labelledby="incident-timeline-heading">
        <h2 id="incident-timeline-heading" className={SECTION_TITLE_CLASS}>
          {t("incidentExport.timelineHeading")}
        </h2>
        <p className="mt-1 max-w-prose text-sm text-muted">
          {t("incidentExport.timelineDescription")}
        </p>
        <NoRollCallNote timeline={doc.timeline} t={t} />
        {doc.timeline.length === 0 ? null : (
          <TimelineGroups
            timeline={doc.timeline}
            t={t}
            memberList={memberList}
            dateTime={dateTime}
            className={sectionCardClass({
              padding: "none",
              className: "mt-3 divide-y divide-border",
            })}
          />
        )}
      </section>

      <DepartureLogClosing emptyReports={doc.incidentReports.length === 0}>
        <IncidentReportsSection
          reports={doc.incidentReports}
          reportHref={reportHref}
          t={t}
          locale={locale}
          timeZone={doc.meta.timezone}
        />

        <DepartureLogFooter hash={doc.contentHash} version={doc.hashVersion} t={t} />
      </DepartureLogClosing>
    </div>
  );
}

function DiverEvidence({ doc, dateTime, t }: LogSection) {
  const agencyText = (agency: string) => {
    const known = keysOf(AGENCY_KEYS).find((candidate) => candidate === agency);
    return t(known ? AGENCY_KEYS[known] : AGENCY_KEYS.other);
  };

  const waiverHeader = sharedWaiverHeader(
    doc.roster.map((diver) => (diver.identityWithheld ? null : diver.waiver)),
  );

  return (
    <section aria-labelledby="incident-evidence-heading" className="break-inside-avoid">
      <h2 id="incident-evidence-heading" className={SECTION_TITLE_CLASS}>
        {t("incidentExport.evidenceHeading")}
      </h2>
      <p className="mt-1 max-w-prose text-sm text-muted">
        {t("incidentExport.evidenceDescription")}
      </p>
      {waiverHeader ? (
        <p className="mt-2 max-w-prose text-sm font-medium">{waiverHeaderText(t, waiverHeader)}</p>
      ) : null}
      <ul
        className={sectionCardClass({
          padding: "none",
          className: "mt-3 divide-y divide-border",
        })}
      >
        {doc.roster.map((diver) => (
          <li key={diver.bookingId} className="break-inside-avoid px-5 py-3">
            <p className="font-semibold">{diver.fullName}</p>
            {diver.identityWithheld || !diver.waiver ? (
              <p className="mt-1 text-sm text-muted">{t("incidentExport.identityWithheld")}</p>
            ) : (
              <p className="mt-1 text-sm">
                <WaiverLine
                  t={t}
                  waiver={diver.waiver}
                  dateTime={dateTime}
                  underHeader={matchesWaiverHeader(diver.waiver, waiverHeader)}
                />
              </p>
            )}
            <CertificationEvidence
              diver={diver}
              t={t}
              agencyText={agencyText}
              dateTime={dateTime}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function DivesAsRun({ doc, locale, t }: Omit<LogSection, "dateTime"> & { locale: string }) {
  return (
    <section aria-labelledby="incident-executed-dive-heading">
      <h2 id="incident-executed-dive-heading" className={SECTION_TITLE_CLASS}>
        {t("incidentExport.executedDiveHeading")}
      </h2>
      <p className="mt-1 max-w-prose text-sm text-muted">
        {t("incidentExport.executedDiveDescription")}
      </p>
      {doc.executedDives.length === 0 ? (
        <p className="mt-3 text-sm font-semibold">{t("incidentExport.executedDiveEmpty")}</p>
      ) : (
        <ExecutedDivesTable
          dives={doc.executedDives}
          locale={locale}
          timeZone={doc.meta.timezone}
          t={t}
        />
      )}
    </section>
  );
}
