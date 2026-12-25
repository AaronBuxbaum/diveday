import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";

export type ReviewStatus = "boarded" | "not_boarded";

/** One held observation being looked at again: the roster it is read against, and the answer chosen. */
export type ReviewAttempt = {
  current: OfflineManifestPayload | null;
  original: { name: string | null; sameAssignment: boolean } | null;
  status: ReviewStatus | null;
  busy: boolean;
  failed: boolean;
  discarding: boolean;
};

export type ReviewAttemptEvent =
  | { type: "load-started" }
  | { type: "original-read"; name: string | null; sameAssignment: boolean }
  | { type: "loaded"; current: OfflineManifestPayload }
  | { type: "chose"; status: ReviewStatus }
  | { type: "send-started" }
  | { type: "refused" }
  | { type: "finished" }
  | { type: "failed" }
  | { type: "discard-asked" };

export const REVIEW_NOT_STARTED: ReviewAttempt = {
  current: null,
  original: null,
  status: null,
  busy: false,
  failed: false,
  discarding: false,
};

export function reviewAttemptReducer(
  state: ReviewAttempt,
  event: ReviewAttemptEvent,
): ReviewAttempt {
  switch (event.type) {
    case "load-started":
      return { ...state, busy: true, failed: false, original: null };
    case "original-read":
      return { ...state, original: { name: event.name, sameAssignment: event.sameAssignment } };
    case "loaded":
      return { ...state, current: event.current, busy: false };
    case "chose":
      return { ...state, status: event.status };
    case "send-started":
      return { ...state, busy: true, failed: false };
    case "refused":
      return {
        ...state,
        current: null,
        status: null,
        original: null,
        busy: false,
        failed: true,
      };
    case "finished":
      return { ...state, busy: false };
    case "failed":
      return { ...state, busy: false, failed: true };
    case "discard-asked":
      return { ...state, discarding: true };
  }
}
