"use client";

import { type ReactNode, useState } from "react";
import { sessionInvalidationGeneration } from "@/components/session-invalidation";
import { useDeadlinePassed } from "@/components/use-deadline-passed";
import { useHydrated } from "@/components/use-hydrated";
import { useOnline } from "@/components/use-online";
import { useRosterConfirmation } from "@/components/use-roster-confirmation";
import { manifestHistoryCookieName, readManifestHistoryCookie } from "./manifest-history-cookie";

const FIRST_CHECK_MS = 10_000;

/** The nonce is a non-authorizing challenge and contains no user data. */
function leaveTokenInCookie(tripId: string, token: string): boolean {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  try {
    // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not available on all supported devices.
    document.cookie = `${manifestHistoryCookieName(tripId)}=${token}; Path=/; Max-Age=60; SameSite=Lax${secure}`;
    return readManifestHistoryCookie(document.cookie, tripId) === token;
  } catch {
    return false;
  }
}

/** Confirms the rendered roster, independently of the age of the offline copy. */
export function ManifestRosterFreshness({
  renderToken,
  renderProof,
  renderId,
  tripId,
  checkpoint = "departure",
  historyScope,
  readCompletedAt,
  readCompletedLabel,
  requireCommit = false,
  confirmedLine,
  unconfirmedLine,
  compact = false,
}: {
  renderToken?: string;
  renderProof?: string;
  renderId: string;
  tripId: string;
  checkpoint?: string;
  historyScope: string;
  readCompletedAt: number;
  readCompletedLabel: string;
  requireCommit?: boolean;
  /**
   * The two lines, drawn by the server: the one that says the roll call may be stale never waits
   * on a provider above it, and a phone with no signal already holds it.
   */
  confirmedLine: ReactNode;
  unconfirmedLine: ReactNode;
  compact?: boolean;
}) {
  const drawnWithThePage = !useHydrated();
  const [firstCheck] = useState(() => ({
    held: drawnWithThePage,
    deadline: performance.now() + FIRST_CHECK_MS,
  }));
  const firstCheckOverdue = useDeadlinePassed(firstCheck.deadline);
  const online = useOnline();
  const { answered, confirmed, history } = useRosterConfirmation(
    {
      ...{ tripId, checkpoint, renderId, renderToken, renderProof },
      ...{ historyScope, readCompletedAt, readCompletedLabel, requireCommit },
    },
    leaveTokenInCookie,
  );

  const historicalLabel =
    history?.scope === historyScope && history.generation === sessionInvalidationGeneration()
      ? history.label
      : "";
  const checkingQuietly = firstCheck.held && online && !answered && !firstCheckOverdue;
  const freshness =
    confirmed && historicalLabel ? "confirmed" : checkingQuietly ? "checking" : "unconfirmed";
  if (compact && freshness !== "unconfirmed")
    return <span hidden data-roster-freshness={freshness} />;
  return (
    <p role="status" data-roster-freshness={freshness} className="text-sm font-medium text-muted">
      {freshness === "checking" && drawnWithThePage ? (
        <span className="roster-warning-held">{unconfirmedLine}</span>
      ) : (
        <span>
          {
            { confirmed: confirmedLine, checking: "\u00a0", unconfirmed: unconfirmedLine }[
              freshness
            ]
          }
        </span>
      )}
      {historicalLabel ? (
        <>
          {" "}
          · <span>{historicalLabel}</span>
        </>
      ) : null}
    </p>
  );
}

function setCookie(tripId: string, value: string): void {
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is missing on supported phones, and its write is not done before the page goes
  document.cookie = `${manifestHistoryCookieName(tripId)}=${value}`;
}

function writeManifestHistoryCookie(tripId: string, token: string): void {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  setCookie(tripId, `${token}; Path=/; Max-Age=60; SameSite=Lax${secure}`);
}

export function clearManifestHistoryCookie(tripId: string): void {
  setCookie(tripId, "; Path=/; Max-Age=0");
}
