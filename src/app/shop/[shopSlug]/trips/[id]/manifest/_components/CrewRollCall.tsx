import Link from "next/link";
import type {
  RollCallAction,
  RollCallButtonCopy,
} from "@/app/shop/[shopSlug]/trips/[id]/_components/RollCallButton";
import { RollCallMark } from "@/components/RollCallMark";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass, TONE_PANEL_CLASS } from "@/components/ui/card";
import { ITEM_TITLE_CLASS, SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { buddyAlertText } from "@/i18n/buddy-labels";
import { rollCallLabelText } from "@/i18n/manifest-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { staffJobWithRatings } from "@/i18n/staff-role-labels";
import {
  type ManifestBuddyTeam,
  type RollCallCheckpoint,
  rollCallLabel,
  type TripManifest,
} from "@/lib/boarding/manifests";
import { formatDateTimeTz } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { crewRowId, scopedId } from "@/lib/trips/element-id";
import { EmergencyTextLink } from "./EmergencyTextLink";
import type { EmergencyTextFacts } from "./emergency-text";
import { MissingDiverControls, type MissingDiverRowActions } from "./missing-diver-controls";
import { PersonBuddyList } from "./PersonBuddyList";
import { PersonSheet, type PersonTrailEntry } from "./PersonSheet";
import { personStatusTone } from "./person-status-tone";
import { personTrailWithCurrentRecord } from "./person-trail";
import {
  PAPER_ROW_CLASS,
  paperRowTone,
  ROLL_CALL_ROW_CLASS,
  ROLL_CALL_ROW_TONE,
  ROW_DISCLOSURE_PANEL_CLASS,
  ROW_DISCLOSURE_SUMMARY_CLASS,
  RollCallBackAboardControl,
  RollCallExceptionControl,
  RollCallMarkButton,
  rollCallMarkState,
  rollCallRecordedTone,
  rollCallRowState,
  rollCallRuleClass,
  rollCallScrollMargin,
} from "./RollCallControls";

/**
 * Who to call for one crew member — the same fact, in the same words, as a
 * diver's `DiverFacts` emergency-contact line, and rendered by the same rule:
 * behind the row's disclosure on screen, unconditionally on paper.
 *
 * Twice per row, deliberately, exactly as a diver's is: the person sheet
 * contributes nothing to print, and the printed manifest is the document a
 * coastguard reads, so it keeps every fact without asking paper to disclose.
 *
 * `labelled` is what differs between the two placements. On screen the
 * disclosure's own summary is already the words "Emergency contact", so
 * repeating them inside the panel is the same label twice a line apart; on
 * paper there is no summary, so the label has to be there.
 */
function CrewFacts({
  member,
  labelled,
  textDraft,
  t,
}: {
  member: TripManifest["crew"][number];
  labelled: boolean;
  /** "Draft a text" under the contact (issue #4256), on the screen's sheet only. */
  textDraft?: EmergencyTextFacts;
  t: StaffTranslator;
}) {
  const { emergencyContactName: name, emergencyContactPhone: phone } = member;
  return (
    <p className="text-base">
      {labelled ? <span className="font-bold">{t("manifest.emergencyContactLabel")}</span> : null}
      <span className={`text-muted${labelled ? " mt-0.5 block" : ""}`}>
        {name && phone ? (
          <>
            {name} ·{" "}
            {/* Never broken across lines — a number a crew member reads aloud
                in an emergency is the last string on this page that should be
                reassembled by eye. Same rule, same reason, as a diver's. */}
            <span className="whitespace-nowrap">{phone}</span>
            {textDraft ? (
              <span className="block">
                <EmergencyTextLink
                  facts={textDraft}
                  personName={member.fullName}
                  phone={phone}
                  t={t}
                />
              </span>
            ) : null}
          </>
        ) : (
          // Said in words rather than left blank. Nobody is asked for a crew
          // contact at hire, so absence is the common case — and an empty space
          // on the sheet reads as "nothing to say here" rather than "we do not
          // know who to call for the divemaster".
          t("manifest.notOnFile")
        )}
      </span>
    </p>
  );
}

/**
 * The crew half of the head count (DOM-H1, ADR
 * 20260804-crew-roll-call-is-per-person).
 */
export function CrewRollCall({
  crew,
  selectedPersonId,
  checkpoint,
  idPrefix,
  isDeparture,
  shopSlug,
  tripId,
  locale,
  timezone,
  divers,
  todayTrailBySubject,
  crewRollCallAction,
  crewRollCallButtonCopy,
  missingDiver,
  rollCallClosed = false,
  buddyTeamLabel,
  paper = false,
  emergencyText,
  t,
}: {
  crew: TripManifest["crew"];
  /** Render one person while keeping all crew results available to buddy references. */
  selectedPersonId?: string;
  checkpoint: RollCallCheckpoint;
  /** Set when a document repeats this block per departure — see `scopedId`. */
  idPrefix?: string;
  isDeparture: boolean;
  shopSlug: string;
  tripId: string;
  locale: string;
  timezone: string;
  /** Full diver rows for resolving buddy states inside a crew member's sheet. */
  divers?: TripManifest["divers"];
  /** The non-implied roll-call events for each crew member across today. */
  todayTrailBySubject?: ReadonlyMap<string, readonly PersonTrailEntry[]>;
  crewRollCallAction: RollCallAction;
  crewRollCallButtonCopy: RollCallButtonCopy;
  /**
   * "Start a missing diver report" and "Missing diver, alert owners now"
   * (issue #2694) for a crew member marked not back aboard, bound to the
   * departure; each null for a reader who may not start a report.
   */
  missingDiver?: MissingDiverRowActions;
  /**
   * A cancelled departure nobody counted on (#2285): every roll-call write is
   * refused, so no row or sheet draws a roll-call control.
   */
  rollCallClosed?: boolean;
  /** A localized, list-formatted buddy-team sentence. */
  buddyTeamLabel: (teams: ReadonlyArray<ManifestBuddyTeam>) => string | null;
  /**
   * Composed as the trip packet's paper (`TripPacket`, B03): each row is
   * its name line and its printed facts, and neither crew link renders.
   */
  paper?: boolean;
  /** "Draft a text" under each crew contact on the sheet (issue #4256). Absent on paper. */
  emergencyText?: EmergencyTextFacts;
  t: StaffTranslator;
}) {
  const visibleCrew = selectedPersonId
    ? crew.filter((member) => member.id === selectedPersonId)
    : crew;
  const crewAssigned = visibleCrew.length;
  // How many named crew another departure still claims (issue #1779), on the
  // same terms as each row's own line below: at the departure checkpoint and
  // only for somebody nobody has tapped yet. The instruction is said once,
  // here; the rows say only which other boat (UX audit 2026-10-07, item 3 —
  // two crew members carried the same three-line paragraph each).
  const crewToConfirm = isDeparture
    ? visibleCrew.filter((member) => !member.rollCall && (member.clashes ?? []).length > 0).length
    : 0;
  return (
    <section>
      <h2 className={SECTION_TITLE_CLASS}>{t("manifest.crewHeading")}</h2>
      {crewAssigned === 0 ? (
        // An empty crew list holds the checkpoint open (`crew_none_assigned`),
        // so the one thing to say here is how to close it. This replaces the
        // typed "how many crew are aboard" attestation the manifest used to
        // ask for — a number that named nobody, on a page whose whole point is
        // naming people (ADR 20260804-crew-roll-call-is-per-person).
        // The card itself is on the sheet: the paper the boat carries must not
        // show a "Crew" heading with blank space under it on exactly the
        // departures whose crew half is open (dive-domain review 20260804).
        // Only the link stays off it — a link is not an action on paper.
        // It stands where the crew list's card would, under the same heading,
        // so it is that card in a tone (`TONE_PANEL_CLASS`), not a box of its
        // own shape: a hand-rolled `p-4` with no step and no bed.
        <div className={`mt-3 ${TONE_PANEL_CLASS} border-warning/50 bg-warning/10`}>
          <p className="max-w-prose text-sm">{t("manifest.noCrew")}</p>
          {paper ? null : (
            <Link
              href={`/shop/${shopSlug}/trips/${tripId}?view=edit#crew`}
              className={buttonClass({ size: "boat", className: "mt-3" })}
            >
              {t("manifest.addCrewToTrip")}
            </Link>
          )}
        </div>
      ) : (
        <>
          {/* No standing caption above the list. "Every crew member needs a
              result of their own before this checkpoint closes" is said by the
              summary panel — `manifest.crewAwaiting` — at the moment it is the
              thing holding the checkpoint open, which is the only moment a
              crew member at the rail can act on it. A permanent copy of it
              here was the same sentence twice on one screen. */}
          {/* Per-person crew roll call — the whole crew half of the head
              count since ADR 20260804-crew-roll-call-is-per-person (DOM-H1).
              It says *who*, which is the only way the boat learns that the
              third body aboard is the deckhand and not the divemaster who
              has not surfaced; the typed "how many crew are aboard" count
              that used to sit below this list named nobody. Same control,
              same append-only write, same undo as a diver's — the subject is
              a person, not a booking.

              **No `divide-y`.** It rules the `<li>` itself, and each row's tone
              colours the row's whole border for its stripe, so the rule came
              out `border-strong` on an untouched row — green or red on a
              boarded or missing one — where the diver list's reads `border`.
              Each row draws its own rule inside, off the diver list's helper
              (`rollCallRuleClass`). */}
          {crewToConfirm > 0 && !paper ? (
            <p className="mt-2 max-w-prose text-base font-semibold text-warning-strong">
              {t("manifest.crewClashConfirm", { count: crewToConfirm })}
            </p>
          ) : null}
          <ul
            className={sectionCardClass({
              padding: "none",
              className: "mt-3 overflow-hidden",
            })}
          >
            {visibleCrew.map((member, index) => {
              const rc = member.rollCall;
              const personTrail = personTrailWithCurrentRecord({
                trail: todayTrailBySubject?.get(member.id) ?? [],
                checkpoint,
                rollCall: rc,
                locale,
                timezone,
                t,
              });
              // The same derivation and the same tone order the diver rows
              // read (`rollCallRowState`) — written out twice, the two lists
              // once disagreed about what a colour meant. Crew carry no
              // readiness, so an untouched crew row is always plain slate.
              const rowState = rollCallRowState(checkpoint, rc);
              const { impliedNotBoarded } = rowState;
              const recordedTone = rollCallRecordedTone(rowState);
              // The same one line under the name a diver's row carries: who
              // said what, and when. Nothing said yet says nothing.
              // Time, not a timestamp — the same rule, and the same reason, as
              // a diver's row: same-day at the rail, full on the sheet below.
              const auditLabel = rollCallLabelText(t, rollCallLabel(checkpoint, rc));
              // Crew wear the same capsule rule as a diver — exceptions only,
              // at most one — so a split team reads identically on a
              // divemaster's row and on the row of the diver they lead.
              const teamLabel = buddyTeamLabel(member.buddyTeams ?? []);
              const capsule = member.buddyAlert ? (
                <Badge
                  tone={member.buddyAlert === "separated_after_dive" ? "danger" : "warning"}
                  size="lg"
                  wraps
                  className="max-w-full"
                >
                  <span className="min-w-0 wrap-anywhere">
                    {buddyAlertText(t, member.buddyAlert, member.buddyMissing)}
                  </span>
                </Badge>
              ) : null;
              /**
               * **Printed aboard another boat too, and only while that is still
               * a question** (issue #1779).
               *
               * At the **departure** checkpoint and only for a crew member
               * nobody has tapped yet. Two reasons, both from the
               * `dive-domain-expert` review of this change:
               *
               * 1. A result on this boat is the authority. Once somebody has
               *    said "aboard", a sheet still reading "also rostered on"
               *    contradicts its own roll call.
               * 2. **After a dive it would be an excuse.** An unaccounted-for
               *    crew member at an after-dive count is a body in the water
               *    until proven otherwise, and a pre-written reason for their
               *    absence is exactly the sentence that stops a search for
               *    somebody who went back down for a weight belt.
               *
               * It marks and gates nothing: #1345 settled that the owner
               * assigns crew, and a safety document that declines to print is
               * the wrong direction from every angle.
               */
              const clashes = isDeparture && !rc ? (member.clashes ?? []) : [];
              const crewTrigger = (
                <span data-person-row-name="" className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={`${ITEM_TITLE_CLASS} group-hover/summary:underline`}>
                      {member.fullName}
                    </span>
                    {/* The reader's own words, never the enum: this
                        sheet goes ashore, and a role code with an
                        underscore in it is a database value on a safety
                        document (issue #1680, dive-domain review). */}
                    <span className="text-sm text-muted">
                      {staffJobWithRatings(t, member.roles, member.standingRatings)}
                    </span>
                    {capsule}
                  </span>
                  {clashes.length > 0 ? (
                    <span className="mt-0.5 block text-sm text-warning-strong">
                      {t("manifest.crewClashDetail", {
                        departures: cachedListFormat(locale, {
                          style: "long",
                          type: "conjunction",
                        }).format(clashes.map((clash) => clash.title)),
                      })}
                    </span>
                  ) : null}
                </span>
              );
              return (
                <li
                  key={member.id}
                  // A jump target, exactly as every diver row is: the count
                  // panel's not-back-aboard chips name crew too, and this row
                  // sits below the whole diver roster — so on a phone the chip
                  // is often several screens from the person it names.
                  id={scopedId(idPrefix, crewRowId(member.id))}
                  // `break-inside-avoid` for the same reason a diver's row
                  // carries it: this sheet is printed and goes ashore, and a
                  // crew member's name split across a page boundary is a
                  // defect in the record rather than a layout nit
                  // (`ROLL_CALL_ROW_CLASS`, with the card's corner on paper).
                  // On the packet's paper only the alarm keeps a fill
                  // (`paperRowTone`, B55); the state is in words on the row.
                  data-print-critical={rowState.notBackAboard ? "" : undefined}
                  className={`${ROLL_CALL_ROW_CLASS} ${rollCallScrollMargin(isDeparture)} ${
                    paper
                      ? paperRowTone(recordedTone, false)
                      : recordedTone
                        ? ROLL_CALL_ROW_TONE[recordedTone]
                        : ROLL_CALL_ROW_TONE.awaiting
                  }`}
                >
                  {/* The row's hairline sits on this box, in the rule colour and
                      off the list's first row
                      (`rollCallRuleClass`, K-165); the sheet lays the name and
                      the mark out inside it as one centred row (K-266). */}
                  <div className={rollCallRuleClass(index === 0)}>
                    {paper ? (
                      // The packet's paper (B03): the name line, no sheet or mark.
                      <div data-roll-call-name="" className={PAPER_ROW_CLASS}>
                        {crewTrigger}
                      </div>
                    ) : (
                      <PersonSheet
                        name={member.fullName}
                        triggerLabel={t("manifest.openPersonDetails", { name: member.fullName })}
                        subtitle={t("manifest.personSheetCrewSubtitle", {
                          roles: staffJobWithRatings(t, member.roles, member.standingRatings),
                        })}
                        status={{ text: auditLabel, tone: personStatusTone(rowState) }}
                        trail={personTrail}
                        todayLabel={t("manifest.personSheetToday")}
                        noTodayEventsLabel={t("manifest.personSheetNoTodayEvents")}
                        buddyLabel={t("manifest.personSheetBuddyTeam")}
                        buddy={
                          member.buddyTeams && member.buddyTeams.length > 0 ? (
                            <PersonBuddyList
                              teammates={member.buddyTeams.flatMap((team) => team.others)}
                              divers={divers ?? []}
                              crew={crew}
                              checkpoint={checkpoint}
                              t={t}
                            />
                          ) : null
                        }
                        closeLabel={t("manifest.closePersonDetails")}
                        triggerClassName={ROW_DISCLOSURE_SUMMARY_CLASS}
                        mark={
                          rowState.notBackAboard ? (
                            <RollCallMark state="notBack" />
                          ) : rollCallClosed ? (
                            <RollCallMark state={rollCallMarkState(rowState)} />
                          ) : (
                            <RollCallMarkButton
                              kind="crew"
                              subjectId={member.id}
                              checkpoint={checkpoint}
                              rollCall={rc}
                              action={crewRollCallAction}
                              copy={crewRollCallButtonCopy}
                              markState={rollCallMarkState(rowState)}
                              t={t}
                            />
                          )
                        }
                        trigger={crewTrigger}
                      >
                        {/* The card holds the contact facts alone; the roll-call
                          step stands at the sheet's foot, outside it (B08). */}
                        <div>
                          <div className={ROW_DISCLOSURE_PANEL_CLASS}>
                            <CrewFacts
                              member={member}
                              labelled
                              textDraft={paper ? undefined : emergencyText}
                              t={t}
                            />
                          </div>
                          {/* Both directions out of a stated "not back aboard",
                            at the same cost and neither on the row — the same
                            terms as a diver's, because a divemaster who did not
                            surface is the same claim about the same kind of
                            body (ADR 20260815-offline-can-unsay-a-missing-diver
                            applies it to crew rows in as many words). */}
                          {rowState.notBackAboard && !rollCallClosed ? (
                            <RollCallBackAboardControl
                              kind="crew"
                              subjectId={member.id}
                              checkpoint={checkpoint}
                              subjectName={member.fullName}
                              action={crewRollCallAction}
                              copy={crewRollCallButtonCopy}
                              t={t}
                            />
                          ) : null}
                          {/* The report, from the row that raised it, on the
                            same terms as a diver's (domain review 2026-10-16):
                            the staffer is named in it as affected. */}
                          <MissingDiverControls
                            actions={missingDiver}
                            notBackAboard={rowState.notBackAboard}
                            subject={{ field: "personId", id: member.id }}
                            name={member.fullName}
                            checkpoint={checkpoint}
                            t={t}
                          />
                          {/* The deliberate second step, on the same terms as a
                            diver's. */}
                          {rollCallClosed ? null : (
                            <RollCallExceptionControl
                              kind="crew"
                              subjectId={member.id}
                              checkpoint={checkpoint}
                              isDeparture={isDeparture}
                              rollCall={rc}
                              action={crewRollCallAction}
                              copy={crewRollCallButtonCopy}
                              t={t}
                            />
                          )}
                        </div>
                      </PersonSheet>
                    )}
                  </div>
                  {/* Paper keeps what the person sheet hides on screen: the
                      recorded state as a word, the team, and the contact. The
                      name line above carries the name, role and who-and-when. */}
                  {paper ? (
                    <div className="px-4 pb-4">
                      <p className="flex flex-wrap items-center gap-2">
                        <span
                          className={
                            impliedNotBoarded
                              ? "rounded-full bg-warning-tint px-3 py-1 text-sm font-medium text-warning-strong"
                              : "rounded-full bg-surface px-3 py-1 text-sm font-medium text-muted"
                          }
                        >
                          {rollCallLabelText(t, rollCallLabel(checkpoint, rc))}
                        </span>
                        {teamLabel ? (
                          <Badge tone="neutral">
                            {teamLabel}
                            {member.buddyAlert
                              ? ` · ${buddyAlertText(t, member.buddyAlert, member.buddyMissing)}`
                              : ""}
                          </Badge>
                        ) : null}
                      </p>
                      {rc && !rc.implied ? (
                        <p className="mt-2 text-sm">
                          {t("manifest.crewRollCallRecordedBy", {
                            label: auditLabel,
                            date: formatDateTimeTz(rc.occurredAt, locale, timezone),
                            name: rc.recordedByName,
                          })}
                        </p>
                      ) : null}
                      <div className="mt-2">
                        <CrewFacts member={member} labelled t={t} />
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {crewAssigned > 0 && !paper ? (
        // Crew change on the morning — a hand calls in sick, a second
        // divemaster is added. The roll call names whoever the trip names
        // *now*, so the way to correct it is the trip's own crew list.
        <Link
          href={`/shop/${shopSlug}/trips/${tripId}?view=edit#crew`}
          className={buttonClass({ variant: "secondary", className: "mt-4" })}
        >
          {t("manifest.manageCrewOnTrip")}
        </Link>
      ) : null}
    </section>
  );
}
