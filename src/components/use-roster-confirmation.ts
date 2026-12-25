"use client";

import { useRouter } from "next/navigation";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { nowMs } from "@/lib/time/clock";
import {
  isManifestRereadRunning,
  manifestStaleGeneration,
  subscribeManifestInvalidation,
  subscribeManifestReread,
} from "./manifest-stale-generation";
import {
  confirmRosterRender,
  type RosterRead,
  type RosterRender,
  renderAnswersRead,
  withinDeadline,
} from "./roster-confirmation-request";
import { subscribeSessionInvalidation } from "./session-invalidation";

const CONFIRMATION_MS = 5 * 60 * 1000;

type ReadRef = RefObject<RosterRead>;

/**
 * React Activity tears down effects when a cached page is hidden and runs them again when history
 * returns to it. Each activation gets a new token.
 */
function useReadOnActivation({
  tripId,
  read,
  requestRead,
  withdraw,
  forgetHistory,
}: {
  tripId: string;
  read: ReadRef;
  requestRead: () => boolean;
  withdraw: () => void;
  forgetHistory: () => void;
}) {
  useLayoutEffect(() => {
    // A later activation may belong to a newly signed-in session. Its roster
    // must pass the live post-render session check before confirmation.
    read.current.sessionInvalidated = false;
    const unsubscribeReread = subscribeManifestReread(tripId, requestRead);
    if (!isManifestRereadRunning(tripId, requestRead)) requestRead();
    window.addEventListener("online", requestRead);
    window.addEventListener("offline", withdraw);
    const unsubscribe = subscribeSessionInvalidation(() => {
      read.current.sessionInvalidated = true;
      forgetHistory();
      withdraw();
    });
    const unsubscribeStale = subscribeManifestInvalidation(tripId, () => {
      withdraw();
      read.current.acceptedRender = null;
    });
    return () => {
      window.removeEventListener("online", requestRead);
      window.removeEventListener("offline", withdraw);
      unsubscribe();
      unsubscribeStale();
      unsubscribeReread();
    };
  }, [requestRead, tripId, read, withdraw, forgetHistory]);
}

/** Withdraws a confirmation once its read is too old, also on waking a phone that slept past it. */
function useConfirmationExpiry(confirmed: boolean, read: ReadRef, expire: () => void) {
  useEffect(() => {
    if (!confirmed) return;
    const withdrawIfExpired = () => {
      if (withinDeadline(read.current.started, CONFIRMATION_MS)) return;
      read.current.confirmed = false;
      expire();
    };
    const { started } = read.current;
    const age = started ? Math.max(0, nowMs() - started.wall) : CONFIRMATION_MS;
    const expiry = setTimeout(withdrawIfExpired, Math.max(0, CONFIRMATION_MS - age));
    window.addEventListener("focus", withdrawIfExpired);
    document.addEventListener("visibilitychange", withdrawIfExpired);
    return () => {
      clearTimeout(expiry);
      window.removeEventListener("focus", withdrawIfExpired);
      document.removeEventListener("visibilitychange", withdrawIfExpired);
    };
  }, [confirmed, read, expire]);
}

/**
 * Asks the server for a fresh roster and says when the one on screen is that answer, checked
 * against the live session. A confirmation is withdrawn offline, on any write, and after five
 * minutes.
 */
export function useRosterConfirmation(
  {
    tripId,
    checkpoint,
    renderId,
    renderToken,
    renderProof,
    historyScope,
    readCompletedAt,
    readCompletedLabel,
    requireCommit,
  }: RosterRender,
  /**
   * Leaves the read's token where the next render's request carries it; false when it could not.
   * Must be stable: a new function starts a new read.
   */
  leaveToken: (tripId: string, token: string) => boolean,
) {
  const router = useRouter();
  const [answered, setAnswered] = useState(false);
  const [requestToken, setRequestToken] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [history, setHistory] = useState<{
    scope: string;
    generation: number;
    label: string;
  } | null>(null);
  const read = useRef<RosterRead>({
    requested: null,
    activeToken: null,
    confirmed: false,
    sessionInvalidated: false,
    acceptedRender: null,
    generation: 0,
    started: null,
    checkpoint,
  });

  const requestRead = useCallback(() => {
    const now = read.current;
    now.confirmed = false;
    now.acceptedRender = null;
    setConfirmed(false);
    now.requested = null;
    if (!navigator.onLine || now.sessionInvalidated) {
      now.activeToken = null;
      setRequestToken(null);
      setAnswered(true);
      return false;
    }
    if (!historyScope) {
      now.activeToken = null;
      setRequestToken(null);
      router.refresh();
      return true;
    }
    const token = crypto.randomUUID();
    now.started = { wall: nowMs(), monotonic: performance.now() };
    now.checkpoint = checkpoint;
    now.generation = manifestStaleGeneration(tripId);
    now.activeToken = token;
    if (!leaveToken(tripId, token)) {
      now.activeToken = null;
      setRequestToken(null);
      router.refresh();
      return true;
    }
    now.requested = token;
    setRequestToken(token);
    router.refresh();
    return true;
  }, [tripId, checkpoint, historyScope, router, leaveToken]);

  const withdraw = useCallback(() => {
    setAnswered(true);
    read.current.confirmed = false;
    read.current.activeToken = null;
    read.current.requested = null;
    setRequestToken(null);
    setConfirmed(false);
  }, []);
  const forgetHistory = useCallback(() => setHistory(null), []);
  useReadOnActivation({ tripId, read, requestRead, withdraw, forgetHistory });

  useLayoutEffect(() => {
    const now = read.current;
    const render: RosterRender = {
      ...{ tripId, checkpoint, renderId, renderToken, renderProof },
      ...{ historyScope, readCompletedAt, readCompletedLabel, requireCommit },
    };
    const wasConfirmed = now.confirmed;
    now.confirmed = false;
    if (!requestToken || !renderAnswersRead(render, now, requestToken)) {
      setConfirmed(false);
      if (wasConfirmed && navigator.onLine) requestRead();
      return;
    }
    const previous = now.acceptedRender;
    if (previous?.token === requestToken && previous.id !== renderId) {
      requestRead();
      return;
    }
    now.acceptedRender = { token: requestToken, id: renderId };
    setConfirmed(false);
    return confirmRosterRender({
      render,
      requestToken,
      read,
      onAnswered: () => setAnswered(true),
      onConfirmed: (generation) => {
        read.current.confirmed = true;
        setHistory({ scope: historyScope, generation, label: readCompletedLabel });
        setConfirmed(true);
        setAnswered(true);
      },
    });
  }, [
    renderToken,
    renderProof,
    renderId,
    tripId,
    checkpoint,
    historyScope,
    readCompletedAt,
    readCompletedLabel,
    requireCommit,
    requestToken,
    requestRead,
  ]);

  const expire = useCallback(() => setConfirmed(false), []);
  useConfirmationExpiry(confirmed, read, expire);

  return { answered, confirmed, history };
}
