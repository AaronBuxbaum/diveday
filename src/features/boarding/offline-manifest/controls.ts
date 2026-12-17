import type { Dispatch, SetStateAction } from "react";
import type { OfflineStatement } from "@/features/boarding/manifest-deck";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { DiverLocale } from "@/i18n/settings";
import type { ArrivalStatus } from "@/lib/boarding/arrival";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type {
  OfflineManifestEnvelope,
  OfflineRollCallResult,
} from "@/lib/boarding/offline-manifests";
import type { PreDepartureCheckStatus } from "@/lib/boarding/pre-departure-check";

/** A statement saved on this device: its event, when it was observed, and whether it still waits for signal. */
export type OfflineRecordReceipt = {
  ok: true;
  observedAt: string;
  eventId: string;
  pending: boolean;
};

/** Reached without a live answer (`"unanswered"`), with no signal (`"offline"`), or opened with signal. */
export type CopyCaveat = "online" | "unanswered" | "offline";

export const COPY_CAVEAT_KEY = {
  online: "shared.offlineManifest.single.copyCaveatOnline",
  unanswered: "shared.offlineManifest.single.copyCaveatUnanswered",
  offline: "shared.offlineManifest.single.copyCaveatOffline",
} as const satisfies Record<CopyCaveat, string>;

/**
 * What the offline manifest's sections can do and the device state they read; one object held by
 * `OfflineManifestView`, so a tap means the same thing wherever it is.
 */
export type OfflineTripControls = {
  t: OfflineManifestTranslator;
  locale: DiverLocale;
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
  ) => Promise<OfflineRecordReceipt | false | void>;
  recordChecklistCheck: (checklistItemId: string, status: PreDepartureCheckStatus) => Promise<void>;
  recordArrival: (bookingId: string, status: ArrivalStatus) => Promise<void>;
  reviewTenant?: () => Promise<{ shopSlug: string; round: number } | null>;
  onReviewEnvelope?: (envelope: OfflineManifestEnvelope) => void;
};
