import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { sectionCardClass, TONE_PANEL_CLASS } from "@/components/ui/card";
import { ITEM_TITLE_CLASS, SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { buddyAlertText } from "@/i18n/buddy-labels";
import { rollCallLabelText } from "@/i18n/manifest-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { staffJobWithRatings } from "@/i18n/staff-role-labels";
import type { ManifestBuddyTeam, TripManifest } from "@/lib/boarding/manifest-types";
import {
  type RollCallCheckpoint,
  rollCallLabel,
  rollCallRecordedTone,
  rollCallRowState,
} from "@/lib/boarding/manifests";
import { formatDateTimeTz } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { crewRowId, scopedId } from "@/lib/trips/element-id";
import { CrewFacts } from "./CrewFacts";
import type { EmergencyTextFacts } from "./emergency-text";
import type { MissingDiverRowActions } from "./missing-diver-controls";
import type { PersonTrailEntry } from "./person-trail";
import {
  PAPER_ROW_CLASS,
  paperRowTone,
  ROLL_CALL_ROW_CLASS,
  rollCallRuleClass,
} from "./roll-call-rows";

/** Everything the page reads for the crew half; the live Deck and the paper each take what they draw. */
export type CrewRollCallContext = {
  crew: TripManifest["crew"];
  checkpoint: RollCallCheckpoint;
  /** Set when a document repeats this block per departure — see `scopedId`. */
  idPrefix?: string;
  isDeparture: boolean;
  locale: string;
  timezone: string;
  /** Full diver rows, to resolve a crew member's buddy states. */
  divers: TripManifest["divers"];
  /** The non-implied roll-call events for each crew member across today. */
  todayTrailBySubject?: ReadonlyMap<string, readonly PersonTrailEntry[]>;
  /** Each null for a reader who may not start a report. */
  missingDiver?: MissingDiverRowActions;
  /** A localized, list-formatted buddy-team sentence. */
  buddyTeamLabel: (teams: ReadonlyArray<ManifestBuddyTeam>) => string | null;
  /** "Draft a text" under each crew contact on the live Deck. */
  emergencyText?: EmergencyTextFacts;
  t: StaffTranslator;
};

/** A split team reads the same on a divemaster's row as on the diver they lead. */
export function crewCapsule(member: TripManifest["crew"][number], t: StaffTranslator): ReactNode {
  return member.buddyAlert ? (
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
}

/** At the dock and untapped only: after a dive, another boat's roster would excuse a missing body. */
export function crewClashLine(
  member: TripManifest["crew"][number],
  isDeparture: boolean,
  locale: string,
  t: StaffTranslator,
): ReactNode {
  const clashes = isDeparture && !member.rollCall ? (member.clashes ?? []) : [];
  return clashes.length > 0 ? (
    <span className="mt-0.5 block text-sm text-warning-strong">
      {t("manifest.crewClashDetail", {
        departures: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(
          clashes.map((clash) => clash.title),
        ),
      })}
    </span>
  ) : null;
}

/** The crew half of the head count on the packet's paper (ADR 20260804-crew-roll-call-is-per-person). */
export function CrewRollCall({
  crew,
  checkpoint,
  idPrefix,
  isDeparture,
  locale,
  timezone,
  buddyTeamLabel,
  t,
}: CrewRollCallContext) {
  return (
    <section>
      <h2 className={SECTION_TITLE_CLASS}>{t("manifest.crewHeading")}</h2>
      {crew.length === 0 ? (
        <div className={`mt-3 ${TONE_PANEL_CLASS} border-warning/50 bg-warning/10`}>
          <p className="max-w-prose text-sm">{t("manifest.noCrew")}</p>
        </div>
      ) : (
        <ul className={sectionCardClass({ padding: "none", className: "mt-3 overflow-hidden" })}>
          {crew.map((member, index) => {
            const rc = member.rollCall;
            const rowState = rollCallRowState(checkpoint, rc);
            const label = rollCallLabelText(t, rollCallLabel(checkpoint, rc));
            const teamLabel = buddyTeamLabel(member.buddyTeams ?? []);
            return (
              <li
                key={member.id}
                id={scopedId(idPrefix, crewRowId(member.id))}
                data-print-critical={rowState.notBackAboard ? "" : undefined}
                className={`${ROLL_CALL_ROW_CLASS} ${paperRowTone(rollCallRecordedTone(rowState), false)}`}
              >
                <div className={rollCallRuleClass(index === 0)}>
                  <div data-roll-call-name="" className={PAPER_ROW_CLASS}>
                    <span data-person-row-name="" className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className={ITEM_TITLE_CLASS}>{member.fullName}</span>
                        <span className="text-sm text-muted">
                          {staffJobWithRatings(t, member.roles, member.standingRatings)}
                        </span>
                        {crewCapsule(member, t)}
                      </span>
                      {crewClashLine(member, isDeparture, locale, t)}
                    </span>
                  </div>
                </div>
                <div className="px-4 pb-4">
                  <p className="flex flex-wrap items-center gap-2">
                    <span
                      className={
                        rowState.impliedNotBoarded
                          ? "rounded-full bg-warning-tint px-3 py-1 text-sm font-medium text-warning-strong"
                          : "rounded-full bg-surface px-3 py-1 text-sm font-medium text-muted"
                      }
                    >
                      {label}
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
                        label,
                        date: formatDateTimeTz(rc.occurredAt, locale, timezone),
                        name: rc.recordedByName,
                      })}
                    </p>
                  ) : null}
                  <div className="mt-2">
                    <CrewFacts member={member} t={t} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
