import { type ReactNode, useState } from "react";
import { refusePress, wasMultiTouch } from "@/components/roll-call-touch-guard";
import { ErrorToast, SAFETY_TOAST_MS } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import {
  DeckFlow,
  type DeckPerson,
  deckCopy,
  type OfflineStatement,
  useDeckMutation,
} from "@/features/boarding/manifest-deck";
import { rollCallCheckpointText, rollCallLabelText } from "@/i18n/manifest-labels";
import { physicalPeople } from "@/lib/boarding/manifest-person-counts";
import { isNotBackAboard, rollCallLabel } from "@/lib/boarding/manifests";
import { offlineCausalContext } from "@/lib/boarding/roll-call-offline-causality";
import { OfflineCrewRollCall } from "./CrewRollCall";
import type { OfflineTripControls } from "./controls";
import {
  OfflineDeckDelivery,
  OfflineDeckReference,
  OfflineDeckSafety,
  OfflineStorageNotice,
} from "./DeckNotices";
import { OfflineDiverRow } from "./DiverRollCall";
import { offlineDiverRowFacts } from "./diver-row-facts";
import { PendingRollCallWarning } from "./PendingRollCallWarning";
import type { OfflineTripView } from "./trip-view";

function receiptEvidenceId(state: OfflineTripView["localStates"][number]): string | undefined {
  if (state?.clientEventId) return state.clientEventId;
  const evidence = state?.causalContext?.observedEvidenceIds;
  return evidence?.length === 1 && evidence[0]?.startsWith("client:")
    ? evidence[0].slice(7)
    : undefined;
}

type Subject = { bookingId: string } | { crewPersonId: string };

/**
 * One tap through the Deck: the observation time the crew set rides every
 * statement but a retraction, a saved statement opens its receipt, and a
 * refused or thrown one raises the safety toast on the same person.
 */
function useDeckRecord(controls: OfflineTripControls) {
  const deck = useDeckMutation();
  const [failure, setFailure] = useState(0);
  const record = async (
    subject: Subject,
    statement: OfflineStatement,
    ...standing: [Parameters<OfflineTripControls["record"]>[2]?]
  ) => {
    deck?.setBusy(true);
    try {
      const saved = await controls.record(
        subject,
        deck?.observedAt && statement.status !== "cleared"
          ? { ...statement, occurredAt: deck.observedAt }
          : statement,
        ...standing,
      );
      if (saved)
        deck?.saved(
          "bookingId" in subject ? subject.bookingId : subject.crewPersonId,
          statement.status,
          saved,
        );
      // mutation-ok: any count above zero draws the toast; the step size is not shown
      else setFailure((value) => value + 1);
    } catch {
      // mutation-ok: any count above zero draws the toast; the step size is not shown
      setFailure((value) => value + 1);
    } finally {
      deck?.setBusy(false);
    }
  };
  const toast =
    failure > 0 ? (
      <ErrorToast
        occurrenceKey={failure}
        durationMs={SAFETY_TOAST_MS}
        message={controls.t("shared.offlineManifest.single.record.genericError")}
      />
    ) : null;
  return { deck, record, toast };
}

function SavedPersonButton({
  subject,
  statement,
  controls,
  label,
  disabled,
}: {
  subject: Subject;
  statement: OfflineStatement;
  controls: OfflineTripControls;
  label: string;
  disabled: boolean;
}) {
  const { record, toast } = useDeckRecord(controls);
  const [pending, setPending] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={disabled || pending}
        aria-busy={pending}
        className={buttonClass({ size: "deck", className: "w-full" })}
        onClick={async (event) => {
          if (wasMultiTouch()) {
            refusePress(event.currentTarget);
            return;
          }
          setPending(true);
          try {
            await record(subject, statement);
          } finally {
            setPending(false);
          }
        }}
      >
        {pending ? controls.t("words.busy.saving") : label}
      </button>
      {toast}
    </>
  );
}

/**
 * Takes back the statement whose receipt is on screen, by the event id that
 * receipt carries: the Deck draws this only on a receipt, and every offline
 * receipt names its event.
 */
function UndoButton({
  subject,
  controls,
  label,
  disabled,
}: {
  subject: Subject;
  controls: OfflineTripControls;
  label: string;
  disabled: boolean;
}) {
  const { deck, record, toast } = useDeckRecord(controls);
  const [pending, setPending] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={disabled || pending}
        aria-busy={pending}
        className={buttonClass({ variant: "link", size: "boat" })}
        onClick={async (event) => {
          if (wasMultiTouch()) {
            refusePress(event.currentTarget);
            return;
          }
          setPending(true);
          try {
            await record(subject, { status: "cleared", retractsClientEventId: deck?.eventId });
          } finally {
            setPending(false);
          }
        }}
      >
        {pending ? controls.t("words.busy.saving") : label}
      </button>
      {toast}
    </>
  );
}

function OfflineDeckDetails({
  view,
  controls,
  index,
  crew,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
  index: number;
  crew: boolean;
}) {
  const { record, toast } = useDeckRecord(controls);
  const wrapped: OfflineTripControls = { ...controls, record: async (...args) => record(...args) };
  const member = view.crewWithKeys[index];
  const diver = view.manifest.divers[index];
  return (
    <>
      {crew && member ? (
        <OfflineCrewRollCall view={{ ...view, crewWithKeys: [member] }} controls={wrapped} />
      ) : diver ? (
        <ul>
          <OfflineDiverRow diver={diver} index={index} view={view} controls={wrapped} />
        </ul>
      ) : null}
      {toast}
    </>
  );
}

/**
 * What the Deck says about one role at this checkpoint, guest or crew alike:
 * still to count until a statement stands and no report is open, and the
 * saved statement's words and delivery, and the review a recount or an
 * earlier observation still asks for. Its observation time is the receipt's.
 */
function deckRollCallFacts(
  view: OfflineTripView,
  controls: OfflineTripControls,
  state: OfflineTripView["localStates"][number],
  row: { recountRequired?: boolean; historicalReviewRequired?: boolean },
  problem: boolean,
) {
  const { t } = controls;
  const review = row.historicalReviewRequired
    ? t("manifest.deck.historicalReviewRequired")
    : row.recountRequired
      ? `${t("manifest.deck.recountRequired")} · ${t("manifest.deck.recountOfflineGuidance")}`
      : undefined;
  return {
    outstanding: !state || problem,
    requiresReview: problem || !!row.recountRequired || !!row.historicalReviewRequired,
    eventId: receiptEvidenceId(state),
    pending: state?.pending,
    status: state
      ? [
          rollCallLabelText(t, rollCallLabel(view.checkpoint, state)),
          state.pending ? t("manifest.deck.pendingReceipt") : undefined,
          review,
        ]
          .filter(Boolean)
          .join(" · ")
      : review,
  };
}

export function OfflineDeckRollCall({
  view,
  controls,
  attention,
  details,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
  attention?: ReactNode;
  details: ReactNode;
}) {
  const { t } = controls;
  const timeZone = view.envelope.snapshot.shop.timezone;
  const guestPeople: DeckPerson[] = view.manifest.divers.map((diver, index) => {
    const facts = offlineDiverRowFacts(diver, index, view, controls);
    const subject = { bookingId: diver.bookingId };
    const problem =
      facts.missing ||
      offlineCausalContext(view.envelope.snapshot, view.envelope.events, subject, view.checkpoint)
        .conflict;
    const person = deckRollCallFacts(view, controls, view.localStates[index], diver, problem);
    return {
      ...person,
      id: diver.bookingId,
      name: diver.fullName,
      role: t("manifest.deck.guest"),
      attention: person.requiresReview || facts.blockedAtDock,
      record: problem ? (
        <p className="font-semibold text-danger">{t("manifest.deck.missing")}</p>
      ) : facts.showBoardControl ? (
        <SavedPersonButton
          subject={subject}
          statement={{ status: "boarded" }}
          controls={controls}
          disabled={view.expired}
          label={t("manifest.deck.record", { name: diver.fullName })}
        />
      ) : (
        <p className="font-semibold text-danger">{facts.statusLine}</p>
      ),
      undo: (
        <UndoButton
          subject={subject}
          controls={controls}
          disabled={view.expired}
          label={t("manifest.deck.undo", { name: diver.fullName })}
        />
      ),
      details: (
        <>
          {view.isDeparture &&
          facts.blockedAtDock &&
          !problem &&
          !diver.notHere &&
          !diver.turnedAway ? (
            <div className="space-y-3">
              <p>{t("manifest.deck.physicalHint")}</p>
              <SavedPersonButton
                subject={subject}
                statement={{ status: "boarded", physicalPresenceOnly: true }}
                controls={controls}
                disabled={view.expired}
                label={t("manifest.deck.physical", { name: diver.fullName })}
              />
            </div>
          ) : null}
          <OfflineDeckDetails view={view} controls={controls} index={index} crew={false} />
        </>
      ),
    };
  });
  const crewPeople: DeckPerson[] = view.crewWithKeys.map((member, index) => {
    const subject = { crewPersonId: member.id };
    const problem =
      isNotBackAboard(view.checkpoint, member.state) ||
      Boolean(
        member.id &&
          offlineCausalContext(
            view.envelope.snapshot,
            view.envelope.events,
            subject,
            view.checkpoint,
          ).conflict,
      );
    const person = deckRollCallFacts(view, controls, member.state, member, problem);
    return {
      ...person,
      id: member.id,
      name: member.fullName,
      role: t("manifest.deck.crew"),
      attention: person.requiresReview || !member.id,
      record: problem ? (
        <p className="font-semibold text-danger">{t("manifest.deck.missing")}</p>
      ) : (
        <SavedPersonButton
          subject={subject}
          statement={{ status: "boarded" }}
          controls={controls}
          disabled={view.expired || !member.id}
          label={t("manifest.deck.record", { name: member.fullName })}
        />
      ),
      undo: (
        <UndoButton
          subject={subject}
          controls={controls}
          disabled={view.expired}
          label={t("manifest.deck.undo", { name: member.fullName })}
        />
      ),
      details: <OfflineDeckDetails view={view} controls={controls} index={index} crew />,
    };
  });
  const people = [...guestPeople, ...crewPeople];
  const totalPeople = physicalPeople(view.manifest.divers, view.crewWithKeys);
  // Every role still needs its own evidence. A missing/conflicting role keeps
  // that physical person unresolved even when their other role is aboard.
  const outstandingPeople = physicalPeople(
    view.manifest.divers.filter((_diver, index) => guestPeople[index].outstanding),
    view.crewWithKeys.filter((_member, index) => crewPeople[index].outstanding),
  );
  return (
    <DeckFlow
      key={`${view.manifest.trip.id}:${view.checkpoint}:${controls.selectedMeetingDay}`}
      people={people}
      copy={deckCopy(t)}
      checkpoint={
        <p className="font-semibold">
          {view.manifest.trip.title} · {rollCallCheckpointText(t, view.checkpoint)}
        </p>
      }
      progress={t("manifest.deck.progress", {
        count: totalPeople - outstandingPeople,
        total: totalPeople,
      })}
      complete={view.rollCallComplete}
      timeZone={timeZone}
      locale={controls.locale}
      isDeparture={view.isDeparture}
      status={<OfflineDeckSafety view={view} controls={controls} />}
      delivery={<OfflineDeckDelivery view={view} controls={controls} />}
      homeNotice={
        <>
          <PendingRollCallWarning
            t={t}
            pending={view.envelope.events.some((event) => event.syncStatus === "pending")}
          />
          <OfflineStorageNotice t={t} />
        </>
      }
      attention={attention}
      details={
        <>
          <OfflineDeckReference view={view} controls={controls} />
          <p>
            {t(
              controls.copyCaveat === "offline"
                ? "shared.offlineManifest.single.copyCaveatOffline"
                : controls.copyCaveat === "unanswered"
                  ? "shared.offlineManifest.single.copyCaveatUnanswered"
                  : "shared.offlineManifest.single.copyCaveatOnline",
              { when: view.savedAtZoned },
            )}
          </p>
          {details}
        </>
      }
    />
  );
}
