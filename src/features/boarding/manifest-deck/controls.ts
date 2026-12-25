import type { Dispatch, ReactNode, SetStateAction } from "react";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { DiverLocale } from "@/i18n/settings";
import type { ArrivalStatus } from "@/lib/boarding/arrival";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type { OfflineRollCallResult } from "@/lib/boarding/offline-manifest-latest-records";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import type { PreDepartureCheckStatus } from "@/lib/boarding/pre-departure-check";
import type { OfflineStatement } from "./queue-roll-call";

/** A statement saved on this device: its event, when it was observed, and whether it still waits for signal. */
export type OfflineRecordReceipt = {
  ok: true;
  observedAt: string;
  eventId: string;
  pending: boolean;
};

export type RollCallRefusal = { ok: false; message: ReactNode };

export type LivePerson = {
  photoPath?: string | null;
  alerted?: boolean;
  eventId?: string;
  flags?: ReactNode;
  facts?: ReactNode;
  missing?: ReactNode;
  fix?: ReactNode;
};

export type LiveRollCall = {
  closed: boolean;
  people: Readonly<Record<string, LivePerson | undefined>>;
};

/** Reached without a live answer (`"unanswered"`), with no signal (`"offline"`), or opened with signal. */
export type CopyCaveat = "online" | "unanswered" | "offline";

export const COPY_CAVEAT_KEY = {
  online: "shared.offlineManifest.single.copyCaveatOnline",
  unanswered: "shared.offlineManifest.single.copyCaveatUnanswered",
  offline: "shared.offlineManifest.single.copyCaveatOffline",
} as const satisfies Record<CopyCaveat, string>;

/** What the Deck's sections can do and read, so a tap means the same thing wherever it is. */
export type OfflineTripControls = {
  t: OfflineManifestTranslator;
  locale: DiverLocale;
  live?: LiveRollCall;
  refusedTaps?: ReadonlySet<string>;
  message: string;
  /** Opened by the worker because DiveDay did not answer: never worded as live or current. */
  servedWithoutAnswer: boolean;
  copyCaveat: CopyCaveat;
  /** Offered once DiveDay answers in time and nothing waits to send; never followed. */
  liveOffer: string | null;
  setCheckpoint: Dispatch<SetStateAction<RollCallCheckpoint>>;
  selectedMeetingDay?: number;
  setMeetingDay?: (day: number) => void;
  busyBooking: string | null;
  busyChecklistItem: string | null;
  busyArrival: string | null;
  noteDrafts: Record<string, string>;
  setNoteDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  record: (
    subject: { bookingId: string } | { crewPersonId: string },
    statement: OfflineStatement,
    standing?: Pick<OfflineRollCallResult, "state" | "implied">,
    // biome-ignore lint/suspicious/noConfusingVoidType: A callback without a confirmed outcome must never produce a receipt.
  ) => Promise<OfflineRecordReceipt | RollCallRefusal | false | void>;
  recordChecklistCheck: (checklistItemId: string, status: PreDepartureCheckStatus) => Promise<void>;
  recordArrival: (bookingId: string, status: ArrivalStatus) => Promise<void>;
  reviewTenant?: () => Promise<{ shopSlug: string; round: number } | null>;
  onReviewEnvelope?: (envelope: OfflineManifestEnvelope) => void;
};
