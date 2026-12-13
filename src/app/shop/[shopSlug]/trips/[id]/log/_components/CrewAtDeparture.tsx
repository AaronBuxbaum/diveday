import Image from "next/image";
import type { ReactNode } from "react";
import { Table, TBody, Td, THead, Th } from "@/components/ui/table";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { rollCallLabelText } from "@/i18n/manifest-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { staffJobWithRatings } from "@/i18n/staff-role-labels";
import type {
  IncidentExportDocument,
  IncidentRollCallResult,
} from "@/lib/safety/incident-export-document";

/**
 * **The crew at the departure** on the departure log: who crewed, their jobs
 * and buddy teams, and each checkpoint's roll call. `children` is what the
 * log prints under the table about the crew (who was away and said to be working it anyway).
 */
export function CrewAtDeparture({
  doc,
  t,
  dateTime,
  checkpointText,
  checkpointClass,
  children,
  crewPhotos = [],
}: {
  doc: Pick<IncidentExportDocument, "crew" | "meta">;
  t: StaffTranslator;
  dateTime: (isoString: string) => string;
  checkpointText: (checkpoint: string) => string;
  checkpointClass: string;
  children?: ReactNode;
  crewPhotos?: readonly (string | null)[];
}) {
  return (
    <section aria-labelledby="incident-crew-heading">
      <h2 id="incident-crew-heading" className={SECTION_TITLE_CLASS}>
        {t("incidentExport.crewHeading")}
      </h2>
      {doc.crew.length === 0 ? (
        <p className="mt-3 text-sm text-muted">{t("incidentExport.crewNone")}</p>
      ) : (
        <CrewTables
          doc={doc}
          t={t}
          dateTime={dateTime}
          checkpointText={checkpointText}
          checkpointClass={checkpointClass}
          crewPhotos={crewPhotos}
        />
      )}
      {children}
    </section>
  );
}

type CrewTableProps = {
  doc: Pick<IncidentExportDocument, "crew" | "meta">;
  t: StaffTranslator;
  dateTime: (value: string) => string;
  checkpointText: (value: string) => string;
  checkpointClass: string;
  crewPhotos: readonly (string | null)[];
};

function CrewTables(props: CrewTableProps) {
  const checkpoints = props.doc.meta.checkpoints;
  // Six checkpoints print as two-checkpoint sections, as the roster does.
  if (checkpoints.length <= 5) return <CrewTable {...props} checkpoints={checkpoints} />;
  return (
    <>
      {[0, 2, 4].map((start) => (
        <CrewTable
          key={start}
          {...props}
          checkpoints={checkpoints.slice(start, start + 2)}
          checkpointClass="w-auto"
        />
      ))}
    </>
  );
}

function CrewTable({
  doc,
  t,
  dateTime,
  checkpointText,
  checkpointClass,
  checkpoints,
  crewPhotos,
}: CrewTableProps & {
  checkpoints: IncidentExportDocument["meta"]["checkpoints"];
}) {
  return (
    <Table shellClassName="mt-3" minWidth="56rem" stack>
      <THead>
        <Th>{t("incidentExport.colCrewMember")}</Th>
        <Th>{t("incidentExport.colRoles")}</Th>
        <Th>{t("incidentExport.colCrewTeams")}</Th>
        {checkpoints.map((checkpoint) => (
          <Th key={checkpoint} className={checkpointClass}>
            {checkpointText(checkpoint)}
          </Th>
        ))}
      </THead>
      <TBody>
        {doc.crew.map((member, index) => (
          <tr
            // Two crew can share a full name, and the document carries
            // no person id on purpose (the hash covers printed facts
            // only). Static list, never reordered.
            // biome-ignore lint/suspicious/noArrayIndexKey: static, never reordered
            key={index}
          >
            <Td className="font-semibold">
              {crewPhotos[index] ? (
                <Image
                  src={crewPhotos[index]}
                  alt=""
                  width={32}
                  height={32}
                  className="me-2 inline-block rounded-full align-middle"
                />
              ) : null}
              {member.fullName}
            </Td>
            <Td muted label={t("incidentExport.colRoles")}>
              {staffJobWithRatings(t, member.roles, member.currentRatings)}
            </Td>
            {/* Plural on purpose: one divemaster commonly leads
                    several groups on one boat, and this document must
                    print all of them (ADR 20260804-buddy-teams). */}
            <Td muted label={t("incidentExport.colCrewTeams")}>
              {member.buddyTeamNumbers.length === 0
                ? t("incidentExport.crewNoTeams")
                : member.buddyTeamNumbers
                    .map((number) => t("incidentExport.buddyTeam", { number }))
                    .join(", ")}
            </Td>
            {member.rollCall
              .filter((result) => checkpoints.includes(result.checkpoint))
              .map((result) => (
                <RollCallCell
                  key={result.checkpoint}
                  t={t}
                  result={result}
                  dateTime={dateTime}
                  label={checkpointText(result.checkpoint)}
                />
              ))}
          </tr>
        ))}
      </TBody>
    </Table>
  );
}

/** One roll-call result cell: the manifest's own word, plus when and by whom. */
export function RollCallCell({
  t,
  result,
  dateTime,
  label,
}: {
  t: StaffTranslator;
  /** The checkpoint's name, said above the result when the table stacks on a phone. */
  label?: string;
  result: IncidentRollCallResult;
  dateTime: (isoString: string) => string;
}) {
  return (
    <Td label={label}>
      <span
        className={
          result.label === "not_back_aboard"
            ? "font-bold text-danger"
            : result.label === "awaiting"
              ? "text-muted"
              : "font-medium"
        }
      >
        {rollCallLabelText(t, result.label)}
      </span>
      {result.occurredAt && result.recordedByName ? (
        <span className="mt-0.5 block text-xs text-muted [overflow-wrap:anywhere]">
          {t("incidentExport.resultRecordedBy", {
            date: dateTime(result.occurredAt),
            name: result.recordedByName,
          })}
        </span>
      ) : null}
    </Td>
  );
}
