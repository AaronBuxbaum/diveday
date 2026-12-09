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

/**
 * Why the roll call warns that this copy may differ from the live list: it
 * was reached without a live answer (`"unanswered"`), or the device has no
 * signal (`"offline"`), or it is a copy opened with signal (`"online"`).
 */
export type CopyCaveat = "online" | "unanswered" | "offline";

/** Each caveat's sentence, for the roll call and the paper sheet alike. */
export const COPY_CAVEAT_KEY = {
  online: "shared.offlineManifest.single.copyCaveatOnline",
  unanswered: "shared.offlineManifest.single.copyCaveatUnanswered",
  offline: "shared.offlineManifest.single.copyCaveatOffline",
} as const satisfies Record<CopyCaveat, string>;

/**
 * **What the offline manifest's sections can do**, and the device state they
 * read while doing it: the words, the status line, which row is saving, the
 * per-row note drafts, and the three taps
 * that queue an event on this device. Held by `OfflineManifestView`; every
 * section reads the same object, so a tap means the same thing wherever it is.
 */
export type OfflineTripControls = {
  t: OfflineManifestTranslator;
  locale: DiverLocale;
  /** The one status line under the header. */
  message: string;
  /**
   * The service worker opened this copy because DiveDay did not answer, not
   * because the captain asked for it: never worded as live or current.
   */
  servedWithoutAnswer: boolean;
  /**
   * The roll call's line naming the save time and asking for a head count:
   * which instruction it gives. Every saved copy carries one.
   */
  copyCaveat: CopyCaveat;
  /**
   * The live manifest's address once DiveDay answers it again in time and
   * nothing is waiting to send; null otherwise. Offered, never followed.
   */
  liveOffer: string | null;
  setCheckpoint: Dispatch<SetStateAction<RollCallCheckpoint>>;
  /** The diver or crew row saving now, by booking or person id. */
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
