import { nowMs } from "@/lib/time/clock";
import {
  manifestRosterIsCommitted,
  manifestStaleGeneration,
  satisfyPendingManifestReread,
  subscribeManifestRosterCommit,
} from "./manifest-stale-generation";
import { sessionInvalidationGeneration } from "./session-invalidation";

export const ROSTER_READ_DEADLINE_MS = 10_000;

/** What one server render says about itself: which read it answers, and the proof it signed. */
export type RosterRender = {
  tripId: string;
  checkpoint: string;
  renderId: string;
  renderToken?: string;
  renderProof?: string;
  historyScope: string;
  readCompletedAt: number;
  readCompletedLabel: string;
  requireCommit: boolean;
};

/** The read in flight, kept outside React's state so every late answer meets the newest one. */
export type RosterRead = {
  requested: string | null;
  activeToken: string | null;
  confirmed: boolean;
  sessionInvalidated: boolean;
  acceptedRender: { token: string; id: string } | null;
  generation: number;
  started: { wall: number; monotonic: number } | null;
  checkpoint: string;
};

export function withinDeadline(start: RosterRead["started"], limit: number): boolean {
  if (!start) return false;
  const wall = nowMs() - start.wall;
  const monotonic = performance.now() - start.monotonic;
  return wall >= 0 && wall < limit && monotonic >= 0 && monotonic < limit;
}

const isCurrent = (read: RosterRead, tripId: string, token: string) =>
  read.activeToken === token &&
  read.requested === token &&
  withinDeadline(read.started, ROSTER_READ_DEADLINE_MS) &&
  read.generation === manifestStaleGeneration(tripId) &&
  navigator.onLine;

/** Whether this render is the answer to the newest read, whole and in time. */
export function renderAnswersRead(
  render: RosterRender,
  read: RosterRead,
  requestToken: string,
): boolean {
  return (
    render.renderToken === requestToken &&
    Boolean(render.renderProof) &&
    Boolean(render.historyScope) &&
    Number.isSafeInteger(render.readCompletedAt) &&
    render.readCompletedAt > 0 &&
    render.readCompletedAt <= 8_640_000_000_000_000 &&
    Boolean(render.readCompletedLabel) &&
    read.checkpoint === render.checkpoint &&
    isCurrent(read, render.tripId, requestToken)
  );
}

/**
 * Checks the live session after the roster commits. A matching render may have started under a
 * session that was revoked or replaced while it was in flight. Returns the cancel.
 */
export function confirmRosterRender({
  render,
  requestToken,
  read,
  onAnswered,
  onConfirmed,
}: {
  render: RosterRender;
  requestToken: string;
  read: { readonly current: RosterRead };
  /** The server answered something other than a confirmation, or never answered. */
  onAnswered: () => void;
  onConfirmed: (sessionGeneration: number) => void;
}): () => void {
  const { tripId, renderId, renderProof, checkpoint, readCompletedAt, requireCommit } = render;
  const controller = new AbortController();
  const sessionGeneration = sessionInvalidationGeneration();
  let unsubscribeCommit = () => {};
  let superseded = false;
  const timeout = setTimeout(() => controller.abort(), 10_000);
  const stillCurrent = () =>
    !controller.signal.aborted &&
    sessionGeneration === sessionInvalidationGeneration() &&
    isCurrent(read.current, tripId, requestToken);
  const finish = () => {
    if (!stillCurrent()) return;
    const { generation } = read.current;
    if (
      requireCommit &&
      !manifestRosterIsCommitted(tripId, generation, renderId, requestToken, checkpoint)
    )
      return;
    clearTimeout(timeout);
    unsubscribeCommit();
    satisfyPendingManifestReread(tripId, generation);
    onConfirmed(sessionGeneration);
  };
  void fetch(`/api/offline-manifests/${tripId}/roster-confirmation`, {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      nonce: requestToken,
      renderId,
      proof: renderProof,
      checkpoint,
      readCompletedAt,
    }),
    signal: controller.signal,
  })
    .then((response) => {
      const refused = response.status !== 204 || response.redirected;
      if (refused) onAnswered();
      if (refused || !stillCurrent()) return;
      if (requireCommit) unsubscribeCommit = subscribeManifestRosterCommit(tripId, finish);
      finish();
    })
    .catch(() => {
      if (!superseded) onAnswered();
    });
  return () => {
    superseded = true;
    controller.abort();
    unsubscribeCommit();
    clearTimeout(timeout);
  };
}
