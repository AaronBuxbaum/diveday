"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { vibrate } from "@/components/haptics";
import { RollCallTouchCue } from "@/components/RollCallTouchCue";
import { ErrorToast, SAFETY_TOAST_MS } from "@/components/Toast";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { type DiverLocale, toDiverLocale } from "@/i18n/settings";
import { type RollCallCheckpoint, rollCallNoteAllowed } from "@/lib/boarding/manifests";
import {
  OFFLINE_MANIFEST_RECORD_VERSION,
  type OfflineManifestEnvelope,
  type OfflineManifestPayload,
  sendableOfflineRollCallEvents,
} from "@/lib/boarding/offline-manifests";
import { offlineCausalContext } from "@/lib/boarding/roll-call-offline-causality";
import { shopPath } from "@/lib/platform/staff-notices";
import { hasRollCallConflict, RollCallConflicts } from "./CausalConflicts";
import type { LiveRollCall, OfflineTripControls } from "./controls";
import { DeckRollCall } from "./DeckRollCall";
import {
  type LiveRefusal,
  type LiveRollCallContext,
  liveObservedEvidence,
  recordLiveTap,
} from "./live-record";
import { refusedRollCallTaps } from "./queue-roll-call";
import type { RollCallAction } from "./roll-call-answer";
import { offlineTripView } from "./trip-view";
import { useOfflineManifestSaved } from "./use-offline-manifest-saved";

type WordsProps = { children: (t: OfflineManifestTranslator) => ReactNode };

const WORDS = {
  "en-US": dynamic(() =>
    import("@/i18n/live-deck-words.en-US").then(({ liveDeckTranslator }) => ({
      default: ({ children }: WordsProps) => children(liveDeckTranslator),
    })),
  ),
  "es-ES": dynamic(() =>
    import("@/i18n/live-deck-words.es-ES").then(({ liveDeckTranslator }) => ({
      default: ({ children }: WordsProps) => children(liveDeckTranslator),
    })),
  ),
} satisfies Record<DiverLocale, unknown>;

const NEVER = "9999-12-31T00:00:00.000Z";
const READS_NOTHING = () => {};

function refusalWords(
  t: OfflineManifestTranslator,
  payload: OfflineManifestPayload,
  id: string,
  reason: LiveRefusal,
): ReactNode {
  if (reason === "superseded") return t("manifest.tapRefused.superseded");
  if (reason === "boat_full") return t("manifest.tapRefused.boatFull");
  const manifest = payload.manifests[0];
  if (reason === "not_ready" && manifest?.divers.some((diver) => diver.bookingId === id))
    return t.rich("manifest.tapRefused.stillBlocked", {
      tripLink: (chunks) => (
        <Link href={`${shopPath(payload.shop.slug, "trips", manifest.trip.id)}#booking-${id}`}>
          {chunks}
        </Link>
      ),
    });
  return t("manifest.tapRefused.error");
}

function nameOf(payload: OfflineManifestPayload, id: string): string | undefined {
  const manifest = payload.manifests[0];
  return (
    manifest?.divers.find((diver) => diver.bookingId === id)?.fullName ||
    manifest?.crew.find((member) => member.id === id)?.fullName
  );
}

/** The page's own rows under this phone's taps: a tap still being answered is never drawn as standing. */
function liveEnvelope(
  payload: OfflineManifestPayload,
  readAt: string,
  saved: OfflineManifestEnvelope | null,
  sending: ReadonlySet<string>,
): OfflineManifestEnvelope {
  const events = saved?.events ?? [];
  const waiting = new Set(sendableOfflineRollCallEvents(events));
  return {
    snapshot: {
      ...payload,
      version: OFFLINE_MANIFEST_RECORD_VERSION,
      // mutation-ok: nothing on the live page reads the copy's id
      snapshotId: payload.snapshotId ?? "",
      savedAt: readAt,
      expiresAt: NEVER,
    },
    events: events.filter(
      (event) =>
        !sending.has(event.clientEventId) && (event.syncStatus === "applied" || waiting.has(event)),
    ),
    checklistEvents: [],
    arrivalEvents: [],
  };
}

type LiveDeckProps = {
  payload: OfflineManifestPayload;
  readAt: string;
  checkpoint: RollCallCheckpoint;
  locale: string;
  live: LiveRollCall;
  contexts: Readonly<Record<string, LiveRollCallContext | undefined>>;
  actions: { rollCall: RollCallAction; crewRollCall: RollCallAction };
  page: { checkpoint: ReactNode; status: ReactNode; homeNotice: ReactNode; exit: ReactNode };
  attention?: ReactNode;
  details: ReactNode;
};

export function LiveDeckWords({ locale, children }: WordsProps & { locale: DiverLocale }) {
  const Words = WORDS[locale];
  return <Words>{children}</Words>;
}

/** The saved copy's own screen, drawn from the server's rows (ADR 20261222-one-local-first-deck). */
export function LiveDeck(props: LiveDeckProps) {
  const locale = toDiverLocale(props.locale);
  return (
    <LiveDeckWords locale={locale}>
      {(t) => <LiveDeckIn {...props} locale={locale} t={t} />}
    </LiveDeckWords>
  );
}

function LiveDeckIn({
  payload,
  readAt,
  checkpoint,
  locale,
  live,
  contexts,
  actions,
  page,
  attention,
  details,
  t,
}: Omit<LiveDeckProps, "locale"> & { locale: DiverLocale; t: OfflineManifestTranslator }) {
  const router = useRouter();
  const tripId = payload.manifests[0]?.trip.id || "";
  const { saved } = useOfflineManifestSaved(tripId, READS_NOTHING, true);
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [busyBooking, setBusyBooking] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [late, setLate] = useState<{ count: number; message: ReactNode }>({
    count: 0,
    message: null,
  });
  const [refusedLate, setRefusedLate] = useState<ReadonlySet<string>>(new Set());
  const envelope = liveEnvelope(payload, readAt, saved, sending);
  const view = offlineTripView(envelope, checkpoint);
  if (!view) return null;

  const record: OfflineTripControls["record"] = async (subject, statement, standing) => {
    const id = "bookingId" in subject ? subject.bookingId : subject.crewPersonId;
    const note = rollCallNoteAllowed(checkpoint, statement.status, standing)
      ? noteDrafts[id]?.trim() || undefined
      : undefined;
    const clientEventId = crypto.randomUUID();
    const context = contexts[id];
    const seen = offlineCausalContext(envelope.snapshot, envelope.events, subject, checkpoint);
    const startedAt = performance.now();
    setBusyBooking(id);
    setSending((ids) => new Set(ids).add(clientEventId));
    try {
      const kept = await recordLiveTap(
        {
          tripId,
          shopSlug: payload.shop.slug,
          checkpoint,
          subject,
          statement,
          note,
          clientEventId,
          observedAt: statement.occurredAt,
          observedEvidenceIds: liveObservedEvidence(seen.observedEvidenceIds, statement),
          context,
          action: "bookingId" in subject ? actions.rollCall : actions.crewRollCall,
        },
        {
          refusedLate: (reason) => {
            vibrate([40, 40, 40]);
            setRefusedLate((ids) => new Set(ids).add(clientEventId));
            setLate((value) => ({
              // mutation-ok: any count above zero draws the toast; the step size is not shown
              count: value.count + 1,
              message: (
                <>
                  {nameOf(payload, id)} · {refusalWords(t, payload, id, reason)}
                </>
              ),
            }));
          },
          sentTogether: () => router.refresh(),
        },
      );
      if (!kept.ok) return { ok: false, message: refusalWords(t, payload, id, kept.reason) };
      setNoteDrafts(({ [id]: _sent, ...rest }) => rest);
      return kept;
    } finally {
      setSending((ids) => new Set([...ids].filter((item) => item !== clientEventId)));
      setBusyBooking(null);
      window.dispatchEvent(
        new CustomEvent("diveday:mutation-settled", {
          detail: {
            action: "bookingId" in subject ? "roll-call-diver" : "roll-call-crew",
            durationMs: performance.now() - startedAt,
          },
        }),
      );
    }
  };

  const controls: OfflineTripControls = {
    t,
    locale,
    live,
    refusedTaps: new Set([...refusedLate, ...refusedRollCallTaps(saved?.events ?? [])]),
    message: "",
    // mutation-ok: read only by the saved copy's delivery line
    servedWithoutAnswer: false,
    copyCaveat: "online",
    liveOffer: null,
    setCheckpoint: () => {},
    busyBooking,
    busyChecklistItem: null,
    busyArrival: null,
    noteDrafts,
    setNoteDrafts,
    record,
    recordChecklistCheck: async () => {},
    recordArrival: async () => {},
  };
  const conflict = hasRollCallConflict(view);
  return (
    <>
      <DeckRollCall
        view={view}
        controls={controls}
        page={page}
        attention={
          attention || conflict ? (
            <>
              {attention}
              <RollCallConflicts view={view} controls={controls} />
            </>
          ) : undefined
        }
        details={details}
      />
      {late.count > 0 ? (
        <ErrorToast
          occurrenceKey={late.count}
          durationMs={SAFETY_TOAST_MS}
          message={late.message}
        />
      ) : null}
      <RollCallTouchCue message={t("manifest.touchRefused")} />
    </>
  );
}
