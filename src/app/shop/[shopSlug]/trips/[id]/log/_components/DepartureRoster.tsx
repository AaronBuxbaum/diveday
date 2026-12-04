import { Table, TBody, Td, THead, Th } from "@/components/ui/table";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import type { IncidentExportDocument } from "@/lib/safety/incident-export";
import { RollCallCell } from "./CrewAtDeparture";
import { NumberedName } from "./NumberedName";

type Props = {
  doc: IncidentExportDocument;
  t: StaffTranslator;
  dateTime: (value: string) => string;
  checkpointText: (value: string) => string;
  memberList: Intl.ListFormat;
  checkpointClass: string;
};

/**
 * The roster, at the sheet's width. Six checkpoints are nine columns, too many
 * for the page, so a roster that long is three readable two-checkpoint
 * sections, on screen as on paper.
 */
export function DepartureRoster(props: Props) {
  const checkpoints = props.doc.meta.checkpoints;
  if (checkpoints.length <= 5) return <RosterTable {...props} checkpoints={checkpoints} />;
  return (
    <>
      {[0, 2, 4].map((start) => (
        <RosterTable
          key={start}
          {...props}
          checkpoints={checkpoints.slice(start, start + 2)}
          checkpointClass="w-auto"
        />
      ))}
    </>
  );
}

function RosterTable({
  doc,
  t,
  dateTime,
  checkpointText,
  memberList,
  checkpointClass,
  checkpoints,
}: Props & {
  checkpoints: RollCallCheckpoint[];
}) {
  return (
    <Table shellClassName="mt-3" minWidth="56rem" stack>
      <THead>
        <Th>{t("incidentExport.colDiver")}</Th>
        <Th>{t("incidentExport.colEmergencyContact")}</Th>
        <Th>{t("incidentExport.colBuddy")}</Th>
        {checkpoints.map((checkpoint) => (
          <Th key={checkpoint} className={checkpointClass}>
            {checkpointText(checkpoint)}
          </Th>
        ))}
      </THead>
      <TBody>
        {doc.roster.map((diver, index) => (
          <tr key={diver.bookingId}>
            <Td>
              <NumberedName number={index + 1} name={diver.fullName} />
            </Td>
            {/* The name may wrap; the number may not. This is the one
                    document a shop hands an insurer or an authority, and a
                    phone number broken across lines at its hyphens is a number
                    somebody has to reassemble while reading it aloud in a
                    hurry (issue #1035). `Td numeric` would nowrap it, but it
                    would also right-align the whole cell and make a name a
                    figure — so the rule goes on the number itself. The dot
                    before it is glued to the name by a no-break space, so a
                    narrow cell never starts a line with "·". */}
            <Td muted label={t("incidentExport.colEmergencyContact")}>
              {/* A held seat's contact would be the matched person's next
                      of kin (issue #2128): said, never "Not on file". */}
              {diver.identityWithheld ? (
                t("incidentExport.identityWithheld")
              ) : diver.emergencyContactName && diver.emergencyContactPhone ? (
                <>
                  {diver.emergencyContactName}
                  {"\u00a0"}·{" "}
                  <span className="whitespace-nowrap device-text-number">
                    {diver.emergencyContactPhone}
                  </span>
                </>
              ) : (
                t("incidentExport.notOnFile")
              )}
            </Td>
            <Td muted label={t("incidentExport.colBuddy")}>
              {diver.buddy ? (
                <>
                  <span className="font-medium text-foreground">
                    {t("incidentExport.buddyTeam", { number: diver.buddy.teamNumber })}
                  </span>{" "}
                  {/* Every other member, and crew marked as crew — the
                            distinction this document exists to keep, since
                            "accompanied by a divemaster" and "nobody paired
                            them" used to print the same. */}
                  {memberList.format(
                    diver.buddy.members.map((member) =>
                      member.isCrew
                        ? `${member.fullName} (${t("incidentExport.buddyCrewTag")})`
                        : member.fullName,
                    ),
                  )}
                  <span className="block text-xs">
                    {diver.buddy.pairedByName && diver.buddy.pairedAt
                      ? t("incidentExport.buddyPairedBy", {
                          name: diver.buddy.pairedByName,
                          at: dateTime(diver.buddy.pairedAt),
                        })
                      : t("incidentExport.buddyPairedByUnknown")}
                  </span>
                </>
              ) : (
                t("incidentExport.noBuddyRecorded")
              )}
            </Td>
            {diver.rollCall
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
