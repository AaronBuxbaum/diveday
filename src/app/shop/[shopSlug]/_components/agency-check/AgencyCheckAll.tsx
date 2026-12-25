"use client";

import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { useAgencyCheckHost } from "./AgencyCheckHost";
import { type AgencyCheckQueueState, agencyCheckCardsToRun } from "./agency-check-state";

/** Fewer than this and the rows' own buttons are the whole job. */
const CHECK_ALL_FROM = 2;

/**
 * **"Check all 9 cards with their agencies"**, for one departure (H-20261008-cert-check-extension).
 * Drawn only with the DiveDay browser extension, and only when the departure holds at least two
 * cards it can check that this page has not already settled.
 */
export function AgencyCheckAll({
  cards,
  scope = "departure",
}: {
  /** The departure's checkable cards, in roster order (`listAgencyCheckableCards`). */
  cards: readonly AgencyCheckableCard[];
  scope?: "departure" | "days";
}) {
  const t = useStaffTranslations();
  const host = useAgencyCheckHost();
  if (!host?.hasExtension) return null;
  const { queue } = host;
  const toRun = agencyCheckCardsToRun(cards, host.states);
  if (queue.phase === "idle" && toRun.length < CHECK_ALL_FROM) return null;

  const status =
    queue.phase === "running"
      ? t("trips.roster.agencyCheckAll.progress", { done: queue.done, total: queue.total })
      : queue.phase === "ended"
        ? endedText(t, queue)
        : null;
  const startLabel = t(
    scope === "days"
      ? "trips.roster.agencyCheckAll.startDays"
      : "trips.roster.agencyCheckAll.start",
    { count: toRun.length },
  );

  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1">
      {queue.phase === "running" ? (
        <TapButton
          onClick={host.stopAll}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("trips.roster.agencyCheckAll.stop")}
        </TapButton>
      ) : toRun.length >= CHECK_ALL_FROM ? (
        <TapButton
          onClick={() => host.runAll(cards)}
          disabled={host.busy}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {startLabel}
        </TapButton>
      ) : null}
      <p
        role="status"
        aria-live="polite"
        className={`text-sm ${queue.phase === "ended" && (queue.stopped || queue.left.some((each) => each.skipped > 0)) ? "text-warning-strong" : "text-muted"}`}
      >
        {status}
      </p>
    </div>
  );
}

type EndedRun = Extract<AgencyCheckQueueState, { phase: "ended" }>;

/** What an ended run says: where it stopped and why, or what it came to, and which agencies' cards it left. */
function endedText(t: StaffTranslator, ended: EndedRun): string {
  // Each agency whose other cards the run left, once, after what it came to.
  const left = ended.left
    .filter((each) => each.skipped > 0)
    .map((each) =>
      t("trips.roster.agencyCheckAll.left", { agency: t(AGENCY_KEYS[each.card.agency]) }),
    );
  return [counted(t, ended), ...left].join(" ");
}

/** Where an ended run stopped and why, or what it came to. */
function counted(t: StaffTranslator, ended: EndedRun): string {
  if (ended.stopped) {
    const { outcome, card } = ended.stopped;
    return t(
      outcome === "signed_out"
        ? "trips.roster.agencyCheckAll.stoppedSignedOut"
        : outcome === "extension_reloaded"
          ? "trips.roster.agencyCheckAll.stoppedReloaded"
          : outcome === "transport"
            ? "trips.roster.agencyCheckAll.stoppedTransport"
            : "trips.roster.agencyCheckAll.stopped",
      { name: card.fullName, agency: t(AGENCY_KEYS[card.agency]) },
    );
  }
  const counts = t(
    ended.cancelled
      ? "trips.roster.agencyCheckAll.cancelled"
      : "trips.roster.agencyCheckAll.finished",
    { checked: ended.checked, certified: ended.certified },
  );
  return ended.confirmed > 0
    ? `${counts} ${t("trips.roster.agencyCheckAll.confirmed", { confirmed: ended.confirmed })}`
    : counts;
}
