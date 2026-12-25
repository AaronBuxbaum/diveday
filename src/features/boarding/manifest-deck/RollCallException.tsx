import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import type { RollCallRowState } from "@/lib/boarding/manifests";
import type { OfflineRollCallResult } from "@/lib/boarding/offline-manifest-latest-records";
import type { OfflineTripControls } from "./controls";
import {
  OFFLINE_BOAT_TARGET_CLASS,
  OFFLINE_DISCLOSURE_SUMMARY_CLASS,
  OfflineStatusLabel,
  RollCallNote,
  reTap,
  takesBack,
} from "./shared";

const INK = {
  missing: "border border-danger bg-danger-tint text-danger",
  recorded: "border border-border-strong bg-surface-sunken",
  open: "border border-border-strong bg-surface hover:bg-surface-sunken",
};

/**
 * The exception, a deliberate second step away behind a disclosure, never on the row: a destructive
 * roll-call claim is never a single tap (ADR 20260827-the-departure-is-two-working-surfaces). Both ways
 * out of a missing person cost the same two gestures (ADR 20260815-offline-can-unsay-a-missing-diver).
 * No danger ink until somebody records something. Keyed on the checkpoint by its caller.
 */
export function RollCallException({
  subject,
  subjectKey,
  name,
  state,
  rowState,
  isDeparture,
  isCrew,
  controls,
}: {
  subject: { bookingId: string } | { crewPersonId: string };
  subjectKey: string;
  name: string;
  state: OfflineRollCallResult | undefined;
  rowState: RollCallRowState;
  isDeparture: boolean;
  isCrew: boolean;
  controls: Pick<
    OfflineTripControls,
    "t" | "live" | "busyBooking" | "noteDrafts" | "setNoteDrafts" | "record"
  >;
}) {
  const { t, busyBooking, noteDrafts, setNoteDrafts, record } = controls;
  const live = controls.live?.people[subjectKey];
  const busy = busyBooking === subjectKey;
  const { recordedNotBoarded, notBackAboard: missing, recordedHere } = rowState;
  // mutation-ok: ink only; the words and the recorded state say which this is
  const ink = missing ? INK.missing : recordedNotBoarded ? INK.recorded : INK.open;
  const note = (
    <RollCallNote
      subjectId={subjectKey}
      label={t("manifest.rollCallNoteLabel")}
      // mutation-ok: a draft is a string, so an empty one and a missing one read the same
      value={noteDrafts[subjectKey] ?? ""}
      onChange={(next) => setNoteDrafts((drafts) => ({ ...drafts, [subjectKey]: next }))}
    />
  );
  return (
    <details data-roll-call-exception className="group/offlineexception mt-2 max-w-xl">
      <summary className={OFFLINE_DISCLOSURE_SUMMARY_CLASS}>
        <DisclosureCaret className="group-open/offlineexception:rotate-90" />
        <span className="group-hover/summary:underline">
          {recordedNotBoarded
            ? t("shared.offlineManifest.single.exceptionSummaryRecorded")
            : isDeparture
              ? t("shared.offlineManifest.single.exceptionSummaryDeparture")
              : t("shared.offlineManifest.single.exceptionSummaryAfterDive")}
        </span>
      </summary>
      <div className="mb-1 grid gap-3 rounded-inset border border-border/70 bg-surface-sunken/50 p-3 text-base font-normal text-foreground">
        {/* After a dive, until the alarm stands. Never at the dock, where "not boarded" means "never left". */}
        {isDeparture || missing ? null : note}
        <button
          type="button"
          disabled={busy}
          aria-busy={busy}
          onClick={() =>
            record(
              subject,
              // A re-tap queues a retraction naming its target, only over a statement this device queued
              // (ADR 20260815-an-offline-retraction-names-its-target).
              reTap(state, recordedNotBoarded, "not_boarded", live),
              state,
            )
          }
          // After a dive "not back aboard" has its own visible undo sentence.
          aria-label={
            recordedNotBoarded && isDeparture
              ? isCrew
                ? t("manifest.crewNotAboardCheckAriaLabel")
                : t("manifest.notBoardedCheckAriaLabel")
              : undefined
          }
          className={`${OFFLINE_BOAT_TARGET_CLASS} ${ink}`}
        >
          {busy ? (
            t("words.busy.saving")
          ) : recordedNotBoarded ? (
            isDeparture ? (
              <OfflineStatusLabel variant="checked">
                {isCrew ? t("manifest.crewNotAboardCheck") : t("shared.presence.notBoarded")}
              </OfflineStatusLabel>
            ) : (
              <OfflineStatusLabel variant="danger">
                {t("shared.offlineManifest.single.notBackAboardActive")}
              </OfflineStatusLabel>
            )
          ) : isDeparture ? (
            isCrew ? (
              t("manifest.crewMarkNotAboard")
            ) : (
              t("shared.offlineManifest.single.markNotBoarded")
            )
          ) : (
            t("shared.offlineManifest.single.markNotBackAboard")
          )}
        </button>
        {/* A mark another device made is undone where it was made. */}
        {recordedHere && missing ? (
          <p className="text-sm text-muted">
            {takesBack(state, live)
              ? t("manifest.tapToUndoNotBackAboard")
              : t("shared.offlineManifest.single.markedElsewhere")}
          </p>
        ) : null}
        {/* The sighting, apart from the retraction: they say opposite things, so it sits in its own group below a rule. */}
        {missing ? (
          <div data-roll-call-sighting className="mt-2 grid gap-3 border-t border-border pt-4">
            {isDeparture ? null : note}
            <button
              type="button"
              disabled={busy}
              aria-busy={busy}
              // A positive sighting, never a retraction.
              onClick={() => record(subject, { status: "boarded" }, state)}
              className={`${OFFLINE_BOAT_TARGET_CLASS} border border-success bg-success-tint text-success-strong`}
            >
              {busy
                ? t("words.busy.saving")
                : t("shared.offlineManifest.single.confirmAboard", { name })}
            </button>
          </div>
        ) : null}
      </div>
    </details>
  );
}
