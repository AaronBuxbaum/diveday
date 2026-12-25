"use client";

import { type ReactNode, useState } from "react";
import { vibrate } from "@/components/haptics";
import { refusePress, wasMultiTouch } from "@/components/roll-call-touch-guard";
import { ErrorToast, SAFETY_TOAST_MS } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { rollCallCheckpointText, rollCallLabelText } from "@/i18n/manifest-labels";
import { physicalPeople } from "@/lib/boarding/manifest-person-counts";
import { isNotBackAboard, rollCallLabel } from "@/lib/boarding/manifests";
import { offlineCausalContext } from "@/lib/boarding/roll-call-offline-causality";
import { DeckCrewRows } from "./CrewRollCall";
import type { LivePerson, OfflineTripControls } from "./controls";
import { DeckFlow, type DeckPerson, useDeckMutation } from "./DeckFlow";
import {
  OfflineDeckDelivery,
  OfflineDeckReference,
  OfflineDeckSafety,
  OfflineStorageNotice,
  OtherPhonesLater,
} from "./DeckNotices";
import { DeckDiverRow } from "./DiverRollCall";
import { offlineDiverRowFacts } from "./diver-row-facts";
import { PendingRollCallWarning } from "./PendingRollCallWarning";
import { type OfflineStatement, refusedRollCallTaps } from "./queue-roll-call";
import type { OfflineTripView } from "./trip-view";

function receiptEvidenceId(state: OfflineTripView["localStates"][number]): string | undefined {
  if (state?.clientEventId) return state.clientEventId;
  const evidence = state?.causalContext?.observedEvidenceIds;
  return evidence?.length === 1 && evidence[0]?.startsWith("client:")
    ? evidence[0].slice(7)
    : undefined;
}

type Subject = { bookingId: string } | { crewPersonId: string };

/** The crew's observation time rides every statement but a retraction; a refusal raises the safety toast. */
function useDeckRecord(controls: OfflineTripControls) {
  const deck = useDeckMutation();
  const [failures, setFailures] = useState<{ message?: ReactNode }[]>([]);
  const failure = failures.at(-1);
  const refuse = (message?: ReactNode) => {
    vibrate([40, 40, 40]);
    setFailures((all) => [...all, { message }]);
  };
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
      if (typeof saved === "object" && saved.ok) {
        vibrate(10);
        deck?.saved(
          "bookingId" in subject ? subject.bookingId : subject.crewPersonId,
          statement.status,
          saved,
        );
      } else refuse((saved || undefined)?.message);
    } catch {
      refuse();
    } finally {
      deck?.setBusy(false);
    }
  };
  const toast = failure ? (
    <ErrorToast
      occurrenceKey={failures.length}
      durationMs={SAFETY_TOAST_MS}
      message={failure.message || controls.t("shared.offlineManifest.single.record.genericError")}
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
  const { deck, record, toast } = useDeckRecord(controls);
  const [pending, setPending] = useState(false);
  return (
    <>
      <TapButton
        disabled={disabled || pending || deck?.held === true}
        aria-busy={pending}
        data-deck-held={deck?.held ? "" : undefined}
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
      </TapButton>
      {toast}
    </>
  );
}

/** Takes back the statement whose receipt is on screen, by the event id it carries. */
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
  const brief = deck?.briefUndo === true;
  const resting = brief ? controls.t("shared.undoToast.undo") : label;
  return (
    <>
      <TapButton
        disabled={disabled || pending}
        aria-busy={pending}
        aria-label={brief ? label : undefined}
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
        {pending ? controls.t("words.busy.saving") : resting}
      </TapButton>
      {toast}
    </>
  );
}

function OfflineDeckDetails({
  controls,
  children,
}: {
  controls: OfflineTripControls;
  children: (controls: OfflineTripControls) => ReactNode;
}) {
  const { record, toast } = useDeckRecord(controls);
  return (
    <>
      {children({ ...controls, record })}
      {toast}
    </>
  );
}

/** Still to count until a statement stands and no report is open. */
function deckRollCallFacts(
  view: OfflineTripView,
  controls: OfflineTripControls,
  live: LivePerson | undefined,
  state: OfflineTripView["localStates"][number],
  row: { recountRequired?: boolean; historicalReviewRequired?: boolean },
  problem: boolean,
) {
  const { t } = controls;
  const review = row.historicalReviewRequired
    ? t("manifest.deck.historicalReviewRequired")
    : row.recountRequired
      ? [
          t("manifest.deck.recountRequired"),
          controls.live ? undefined : t("manifest.deck.recountOfflineGuidance"),
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  return {
    outstanding: !state || problem,
    requiresReview:
      problem || !!row.recountRequired || !!row.historicalReviewRequired || !!live?.alerted,
    photoPath: live?.photoPath,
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

function guestPerson(
  diver: OfflineTripView["manifest"]["divers"][number],
  index: number,
  view: OfflineTripView,
  controls: OfflineTripControls,
): DeckPerson {
  const { t } = controls;
  const closed = controls.live?.closed === true;

  const facts = offlineDiverRowFacts(diver, index, view, controls);
  const subject = { bookingId: diver.bookingId };
  const problem =
    facts.missing ||
    offlineCausalContext(view.envelope.snapshot, view.envelope.events, subject, view.checkpoint)
      .conflict;
  const live = controls.live?.people[diver.bookingId];
  const person = deckRollCallFacts(view, controls, live, view.localStates[index], diver, problem);
  return {
    ...person,
    id: diver.bookingId,
    name: diver.fullName,
    role: t("manifest.deck.guest"),
    attention: person.requiresReview || (view.isDeparture && facts.blockedAtDock),
    record: problem ? (
      <p className="font-semibold text-danger">{t("manifest.deck.missing")}</p>
    ) : closed ? (
      <p className="font-semibold text-muted">{t("manifest.deck.notCounted")}</p>
    ) : facts.showBoardControl ? (
      <SavedPersonButton
        subject={subject}
        statement={{ status: "boarded" }}
        controls={controls}
        disabled={view.expired}
        label={t("manifest.deck.record", { name: diver.fullName })}
      />
    ) : (
      <div>
        <p className="font-semibold text-danger">{facts.statusLine}</p>
        {live?.fix}
      </div>
    ),
    undo: closed ? null : (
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
        !closed &&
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
        <OfflineDeckDetails controls={controls}>
          {(wrapped) => (
            <ul>
              <DeckDiverRow diver={diver} index={index} view={view} controls={wrapped} />
            </ul>
          )}
        </OfflineDeckDetails>
      </>
    ),
  };
}

function crewPerson(
  member: OfflineTripView["crewWithKeys"][number],
  view: OfflineTripView,
  controls: OfflineTripControls,
): DeckPerson {
  const { t } = controls;
  const closed = controls.live?.closed === true;

  const subject = { crewPersonId: member.id };
  const problem =
    isNotBackAboard(view.checkpoint, member.state) ||
    Boolean(
      member.id &&
        offlineCausalContext(view.envelope.snapshot, view.envelope.events, subject, view.checkpoint)
          .conflict,
    );
  const live = controls.live?.people[member.id];
  const person = deckRollCallFacts(view, controls, live, member.state, member, problem);
  return {
    ...person,
    id: member.id,
    name: member.fullName,
    role: t("manifest.deck.crew"),
    attention: person.requiresReview || !member.id,
    record: problem ? (
      <p className="font-semibold text-danger">{t("manifest.deck.missing")}</p>
    ) : closed ? (
      <p className="font-semibold text-muted">{t("manifest.deck.notCounted")}</p>
    ) : (
      <SavedPersonButton
        subject={subject}
        statement={{ status: "boarded" }}
        controls={controls}
        disabled={view.expired || !member.id}
        label={t("manifest.deck.record", { name: member.fullName })}
      />
    ),
    undo: closed ? null : (
      <UndoButton
        subject={subject}
        controls={controls}
        disabled={view.expired}
        label={t("manifest.deck.undo", { name: member.fullName })}
      />
    ),
    details: (
      <OfflineDeckDetails controls={controls}>
        {(wrapped) => (
          <DeckCrewRows view={{ ...view, crewWithKeys: [member] }} controls={wrapped} />
        )}
      </OfflineDeckDetails>
    ),
  };
}

export function DeckRollCall({
  view,
  controls,
  attention,
  details,
  page,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
  attention?: ReactNode;
  details: ReactNode;
  /** The live page's own chrome; without it the Deck says it reads a saved copy. */
  page?: { checkpoint: ReactNode; status: ReactNode; homeNotice: ReactNode; exit: ReactNode };
}) {
  const { t } = controls;
  const timeZone = view.envelope.snapshot.shop.timezone;
  const guestPeople = view.manifest.divers.map((diver, index) =>
    guestPerson(diver, index, view, controls),
  );
  const crewPeople = view.crewWithKeys.map((member) => crewPerson(member, view, controls));
  const people = [...guestPeople, ...crewPeople];
  const totalPeople = physicalPeople(view.manifest.divers, view.crewWithKeys);
  // Every role needs its own evidence: a missing role keeps the person unresolved.
  const outstandingPeople = physicalPeople(
    view.manifest.divers.filter((_diver, index) => guestPeople[index]?.outstanding !== false),
    view.crewWithKeys.filter((_member, index) => crewPeople[index]?.outstanding !== false),
  );
  return (
    <DeckFlow
      key={`${view.manifest.trip.id}:${view.checkpoint}:${controls.selectedMeetingDay}`}
      people={people}
      t={t}
      exit={page?.exit}
      checkpoint={
        page?.checkpoint || (
          <p className="font-semibold">
            {view.manifest.trip.title} · {rollCallCheckpointText(t, view.checkpoint)}
          </p>
        )
      }
      progress={t("manifest.deck.progress", {
        count: totalPeople - outstandingPeople,
        total: totalPeople,
      })}
      complete={view.rollCallComplete}
      timeZone={timeZone}
      locale={controls.locale}
      refusedTaps={controls.refusedTaps || refusedRollCallTaps(view.envelope.events)}
      isDeparture={view.isDeparture}
      status={
        <>
          {page?.status}
          <OfflineDeckSafety view={view} controls={controls} />
          {page ? <OtherPhonesLater view={view} t={t} /> : null}
        </>
      }
      delivery={page ? undefined : <OfflineDeckDelivery view={view} controls={controls} />}
      homeNotice={
        page?.homeNotice || (
          <>
            <PendingRollCallWarning
              t={t}
              pending={view.envelope.events.some((event) => event.syncStatus === "pending")}
            />
            <OfflineStorageNotice t={t} />
          </>
        )
      }
      attention={attention}
      details={
        <>
          <OfflineDeckReference view={view} controls={controls} />
          {page ? null : (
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
          )}
          {details}
        </>
      }
    />
  );
}
