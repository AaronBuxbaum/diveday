import { RollCallMark } from "@/components/RollCallMark";
import { RollCallMarkTap, rollCallMarkState } from "@/components/RollCallMarkTap";
import { ROLL_CALL_ROW_TONE } from "@/components/row-tones";
import { ITEM_TITLE_CLASS } from "@/components/ui/typography";
import { rollCallLabelText } from "@/i18n/manifest-labels";
import { rollCallLabel, rollCallRecordedTone, rollCallRowState } from "@/lib/boarding/manifests";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { OfflineTripControls } from "./controls";
import { RollCallException } from "./RollCallException";
import { BUDDY_NAMES_WRAP, buddyNamesList, reTap } from "./shared";
import type { OfflineTripView } from "./trip-view";

/** The crew half of the head count (H-20260814-where-diveday-sit-between). */
// length-ok: over the limit when the rule was set
export function DeckCrewRows({
  view,
  controls,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
}) {
  const {
    checkpoint,
    isDeparture,
    expired,
    crewAssigned,
    completeness,
    crewCounts,
    crewWithKeys,
    crewMissing,
  } = view;
  const { t, locale, busyBooking, record } = controls;
  return (
    <section
      aria-labelledby="offline-crew-heading"
      className={`mt-3 overflow-hidden rounded-inset border ${
        crewMissing
          ? "border-danger bg-danger-tint"
          : completeness.crewAccountedFor
            ? "border-success/40 bg-success/10"
            : "border-border-strong bg-surface"
      }`}
    >
      <div className="p-4 sm:p-5">
        <p
          id="offline-crew-heading"
          className={`text-sm font-bold${crewMissing ? " text-danger" : ""}`}
        >
          {t("shared.offlineManifest.single.crewHeading")}
        </p>
        <p className="mt-1 text-sm">
          {crewMissing
            ? t("shared.offlineManifest.single.crewNotBackAboard", {
                count: crewCounts.crewNotBackAboard,
              })
            : completeness.crewReason === "crew_awaiting"
              ? t("shared.offlineManifest.single.crewAwaiting", {
                  count: crewCounts.crewAwaiting,
                })
              : completeness.crewReason === "crew_none_assigned"
                ? t("shared.offlineManifest.single.crewNoneAssigned")
                : completeness.crewReason === "crew_none_aboard"
                  ? t("shared.offlineManifest.single.crewNoneAboard")
                  : t("shared.offlineManifest.single.crewAllAccountedFor", {
                      assigned: crewAssigned,
                    })}
        </p>
      </div>
      {crewAssigned > 0 ? (
        // Ided like the diver list: a test reaching for a button must say which list.
        <ul id="offline-crew-roll-call" className="divide-y divide-border border-t border-border">
          {crewWithKeys.map((member) => {
            // Hoisted so the guard narrows it for both handlers.
            const crewPersonId = member.id;
            const live = controls.live?.people[crewPersonId];
            const closed = expired || !crewPersonId || controls.live?.closed;
            const crewRowState = rollCallRowState(checkpoint, member.state);
            const missingCrew = crewRowState.notBackAboard;
            const crewTone = rollCallRecordedTone(crewRowState);
            return (
              <li
                key={member.key}
                data-print-critical={missingCrew ? "" : undefined}
                className={`border-s-4 p-4 sm:p-5 ${
                  crewTone ? ROLL_CALL_ROW_TONE[crewTone] : ROLL_CALL_ROW_TONE.awaiting
                }`}
              >
                {/*
                  The passenger row's shape: name, then one status line. No tap on an expired copy or for a crew member
                  with no id. Crew carry no readiness.
                */}
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className={`min-w-0 break-words ${ITEM_TITLE_CLASS}`}>{member.fullName}</h3>
                    <p
                      className={`mt-1 text-base font-semibold break-words ${
                        missingCrew ? "text-danger" : "text-ink"
                      }`}
                    >
                      {rollCallLabelText(t, rollCallLabel(checkpoint, member.state))}
                      {member.state?.pending
                        ? ` ${t("shared.offlineManifest.single.statePendingSuffix")}`
                        : ""}
                    </p>
                    {live?.flags}
                    {/*
                      Printed aboard another boat too: departure only, and only while untapped. After a dive it would be a
                      pre-written excuse for an unaccounted body. It gates nothing.
                    */}
                    {isDeparture && !member.state && (member.clashDepartures ?? []).length > 0 ? (
                      <p className="mt-1 text-sm text-warning-strong">
                        {t("manifest.crewClashDetail", {
                          departures: cachedListFormat(locale, { type: "conjunction" }).format(
                            member.clashDepartures ?? [],
                          ),
                        })}
                      </p>
                    ) : null}
                    {member.state?.note ? (
                      <p className="mt-1 max-w-xl text-base break-words">{member.state.note}</p>
                    ) : null}
                    {/* In the open: a divemaster leading three groups needs this line at the rail. */}
                    {(member.buddyTeamNames ?? []).length > 0 ? (
                      <p className={`mt-1 text-sm text-muted ${BUDDY_NAMES_WRAP}`}>
                        {t("shared.buddyTeam.with", {
                          names: buddyNamesList(locale, member.buddyTeamNames ?? []),
                        })}
                      </p>
                    ) : null}
                  </div>
                  {expired || !crewPersonId ? null : (
                    <div className="flex shrink-0 ps-3">
                      {missingCrew ? (
                        <RollCallMark state="notBack" />
                      ) : closed ? (
                        <RollCallMark state={rollCallMarkState(crewRowState)} />
                      ) : (
                        <RollCallMarkTap
                          state={rollCallMarkState(crewRowState)}
                          label={
                            member.state?.state === "boarded"
                              ? t("manifest.crewAboardCheckAriaLabel")
                              : t("manifest.crewMarkAboard")
                          }
                          busy={
                            busyBooking === crewPersonId || member.state?.evidenceConflict === true
                          }
                          onTap={() =>
                            void record(
                              { crewPersonId },
                              reTap(
                                member.state,
                                member.state?.state === "boarded",
                                "boarded",
                                live,
                              ),
                              member.state,
                            )
                          }
                        />
                      )}
                    </div>
                  )}
                </div>
                {live?.facts}
                {live?.missing}
                {closed ? null : (
                  <RollCallException
                    key={checkpoint}
                    subject={{ crewPersonId }}
                    subjectKey={crewPersonId}
                    name={member.fullName}
                    state={member.state}
                    rowState={crewRowState}
                    isDeparture={isDeparture}
                    isCrew
                    controls={controls}
                  />
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
