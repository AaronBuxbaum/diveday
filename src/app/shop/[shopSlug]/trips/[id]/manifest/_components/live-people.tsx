import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import type { LivePerson } from "@/features/boarding/manifest-deck";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { staffJobWithRatings } from "@/i18n/staff-role-labels";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import {
  isNotBackAboard,
  type RollCallCheckpoint,
  type RollCallRecord,
} from "@/lib/boarding/manifests";
import { withholdHeldSeatParticulars } from "@/lib/bookings/held-seat";
import { shopPath } from "@/lib/platform/staff-notices";
import { CrewFacts } from "./CrewFacts";
import { type CrewRollCallContext, crewCapsule, crewClashLine } from "./CrewRollCall";
import { diverCapsule, diverTypeBadge } from "./DiverRowCapsule";
import { DiverRowPanel } from "./DiverRowPanel";
import { DiverDeckFlags } from "./DiverRowTrigger";
import type { DiverRollCallContext } from "./diver-roll-call-context";
import { diverRowState } from "./diver-row-state";
import { MissingDiverControls } from "./missing-diver-controls";
import { PersonBuddyList } from "./PersonBuddyList";
import { PersonToday } from "./PersonToday";
import { personTrailWithCurrentRecord } from "./person-trail";
import { ROW_DISCLOSURE_PANEL_CLASS } from "./roll-call-rows";

/** A mark the server holds, so any phone may take it back; one implied from the dock is nobody's. */
const standingEventId = (record: RollCallRecord | undefined) =>
  record && !record.implied ? record.eventId : undefined;

/** Why an old time still stands: the mark came from an earlier meeting day. */
function carriedNotBack(
  checkpoint: RollCallCheckpoint,
  record: RollCallRecord | undefined,
  t: StaffTranslator,
) {
  return record?.fromEarlierDay && isNotBackAboard(checkpoint, record) ? (
    <span className="mt-0.5 block text-base text-muted">
      {t("manifest.tapToUndoCarriedNotBackAboard")}
    </span>
  ) : null;
}

/** A held seat's age belongs to a person nobody has confirmed. */
function diverSubtitle(diver: TripManifest["divers"][number], t: StaffTranslator) {
  const words = diver.identityWithheld
    ? t("manifest.personSheetHeldDiverSubtitle")
    : diver.age !== null && diver.age !== undefined
      ? t("manifest.personSheetDiverSubtitle", { age: diver.age })
      : null;
  return words ? <span className="block text-base text-muted">{words}</span> : null;
}

type Diver = TripManifest["divers"][number];

function liveDiver(
  diver: Diver,
  divers: Diver[],
  context: DiverRollCallContext,
  alerted: ReadonlySet<string>,
): LivePerson {
  const { checkpoint, isDeparture, shopSlug, tripId, locale, timezone, t } = context;
  const id = diver.bookingId;
  const state = diverRowState(diver, checkpoint, isDeparture, timezone);
  const flags = (
    <>
      {diverSubtitle(diver, t)}
      <DiverDeckFlags
        diver={diver}
        capsule={diverCapsule(diver, state, t)}
        typeBadge={diverTypeBadge(diver, t)}
        lateAt={state.lateAt}
        checkedInAtDesk={state.checkedInAtDesk}
        locale={locale}
        timezone={timezone}
        t={t}
      />
      {carriedNotBack(checkpoint, diver.rollCall, t)}
    </>
  );
  const facts = (
    <div className="mt-2 space-y-4">
      <PersonToday
        trail={personTrailWithCurrentRecord({
          trail: context.todayTrailByBooking?.get(id) ?? [],
          checkpoint,
          rollCall: diver.rollCall,
          locale,
          timezone,
          t,
        })}
        buddy={
          diver.buddyTeam ? (
            <PersonBuddyList
              teammates={diver.buddyTeam.others}
              divers={divers}
              crew={context.crew}
              checkpoint={checkpoint}
              t={t}
            />
          ) : null
        }
        t={t}
      />
      <DiverRowPanel
        context={context}
        diver={diver}
        state={state}
        bookingNotes={context.notesByBooking.get(id) ?? []}
      />
    </div>
  );
  const missing = (
    <MissingDiverControls
      actions={context.missingDiver}
      notBackAboard={isNotBackAboard(checkpoint, diver.rollCall)}
      subject={{ field: "bookingId", id }}
      name={diver.fullName}
      checkpoint={checkpoint}
      t={t}
    />
  );
  const fix = (
    <Link
      href={`${shopPath(shopSlug, "trips", tripId)}?booking=${id}#booking-${id}`}
      className={buttonClass({ variant: "link", flush: true, className: "min-h-11" })}
    >
      {t("manifest.deck.return")}
    </Link>
  );
  return {
    photoPath: diver.photoPath,
    alerted: alerted.has(id),
    eventId: standingEventId(diver.rollCall),
    flags,
    facts,
    missing,
    fix,
  };
}

function liveCrewMember(
  member: TripManifest["crew"][number],
  divers: Diver[],
  crewContext: CrewRollCallContext,
  { checkpoint, isDeparture, locale, timezone, t }: DiverRollCallContext,
  alerted: ReadonlySet<string>,
): LivePerson {
  const teammates = (member.buddyTeams ?? []).flatMap((team) => team.others);
  const flags = (
    <>
      <span className="block text-base text-muted">
        {staffJobWithRatings(t, member.roles, member.standingRatings)}
      </span>
      {crewCapsule(member, t)}
      {crewClashLine(member, isDeparture, locale, t)}
      {carriedNotBack(checkpoint, member.rollCall, t)}
    </>
  );
  const facts = (
    <div className="mt-3 space-y-4">
      <PersonToday
        trail={personTrailWithCurrentRecord({
          trail: crewContext.todayTrailBySubject?.get(member.id) ?? [],
          checkpoint,
          rollCall: member.rollCall,
          locale,
          timezone,
          t,
        })}
        buddy={
          teammates.length > 0 ? (
            <PersonBuddyList
              teammates={teammates}
              divers={divers}
              crew={crewContext.crew}
              checkpoint={checkpoint}
              t={t}
            />
          ) : null
        }
        t={t}
      />
      <div className={ROW_DISCLOSURE_PANEL_CLASS}>
        <CrewFacts member={member} textDraft={crewContext.emergencyText} t={t} />
      </div>
    </div>
  );
  const missing = (
    <MissingDiverControls
      actions={crewContext.missingDiver}
      notBackAboard={isNotBackAboard(checkpoint, member.rollCall)}
      subject={{ field: "personId", id: member.id }}
      name={member.fullName}
      checkpoint={checkpoint}
      t={t}
    />
  );
  return {
    photoPath: member.photoPath,
    alerted: alerted.has(member.id),
    eventId: standingEventId(member.rollCall),
    flags,
    facts,
    missing,
  };
}

/** Everyone aboard, opened (ADR 20260827-the-departure-is-two-working-surfaces). */
export function livePeople({
  divers: context,
  crew: crewContext,
  alerted,
}: {
  divers: DiverRollCallContext;
  crew: CrewRollCallContext;
  /** People whose owners were told they are missing. */
  alerted: ReadonlySet<string>;
}): Record<string, LivePerson> {
  const divers = context.divers.map(withholdHeldSeatParticulars);
  const people: Record<string, LivePerson> = {};
  for (const diver of divers) people[diver.bookingId] = liveDiver(diver, divers, context, alerted);
  for (const member of crewContext.crew)
    people[member.id] = liveCrewMember(member, divers, crewContext, context, alerted);
  return people;
}
