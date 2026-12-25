"use client";

import Link from "next/link";
import { createContext, type ReactNode, useCallback, useContext, useMemo } from "react";
import type { AgencyListedAddResult } from "@/app/shop/[shopSlug]/divers/[personId]/agency-check-actions";
import { UndoToast } from "@/components/UndoToast";
import { proseLinkClass } from "@/components/ui/button";
import { useCertCheckExtension } from "@/components/useCertCheckExtension";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { AgencyListedKind } from "@/lib/certifications/agency-check";
import {
  AGENCY_CHECK_QUEUE_PAUSE_MS,
  type AgencyCheckableCard,
} from "@/lib/certifications/agency-check-queue";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatDateTimeTz } from "@/lib/time/format";
import { AgencyListedOffer } from "./AgencyListedOffer";
import { agencyCheckMatchedText } from "./agency-check-outcome";
import {
  type AgencyCheckCardState,
  type AgencyCheckHostAction,
  type AgencyCheckNames,
  type AgencyCheckQueueState,
  type AgencyListedHostAction,
  agencyListedOffers,
} from "./agency-check-state";
import { useAgencyChecks } from "./use-agency-checks";

type HostValue = {
  hasExtension: boolean;
  /** Writes a card's last check time in the shop's zone (extension-certs-12). */
  when: (iso: string) => string;
  /** Every card this page has checked, by id, so a row keeps its outcome after the card settles. */
  cards: Record<string, AgencyCheckableCard>;
  states: Record<string, AgencyCheckCardState>;
  /** A check or a run is in flight: every other button waits, one lookup at a time. */
  busy: boolean;
  /** One card's check; `typed` is the name the staffer typed for "Try another spelling". */
  checkOne: (card: AgencyCheckableCard, typed?: AgencyCheckNames) => void;
  undo: (card: AgencyCheckableCard) => Promise<void>;
  queue: AgencyCheckQueueState;
  /** Run these cards one at a time, skipping any this page already settled. */
  runAll: (cards: readonly AgencyCheckableCard[]) => void;
  /** Stop a running "Check all" after the card in flight. */
  stopAll: () => void;
  /** File the ticked cards a match's page listed, as pending. */
  addListed: (
    card: AgencyCheckableCard,
    kinds: AgencyListedKind[],
  ) => Promise<AgencyListedAddResult>;
  /**
   * Where a match's other cards are offered: under the diver's row (a departure, whose rows stay),
   * or in the page's own slot (`AgencyListedOffersSlot`: Today, whose row leaves with the card it
   * was about).
   */
  offersAt: "row" | "slot";
};

const HostContext = createContext<HostValue | null>(null);

/** The page's agency check, or null where no host was drawn (a printed roster). */
export function useAgencyCheckHost(): HostValue | null {
  return useContext(HostContext);
}

/**
 * **The agency check, wherever it is pressed** (H-20261008-cert-check-extension): a departure's
 * Divers tab, Today's "Needs you" list, and one card on the diver record, so
 * every surface has one state machine and one outcome view.
 *
 * One card's check is exactly the diver record's: the extension reads the
 * agency's page in the staffer's own browser, and `agencyCheckAction` decides
 * on the server, with the same match rule, the same stamp of who ran it and
 * the same Undo. What this adds is a place above the rows to keep what each
 * check came to, because a row whose card has just been certified re-renders
 * without it (it is no longer pending, and on Today the row itself may go),
 * and the Undo has to outlive that.
 *
 * It also owns a departure's "Check all": the cards go one at a time through
 * `runAgencyCheckQueue`, which pauses between lookups, skips one unreadable
 * result, stops on two in a row or on a signed-out agency, and stops when the
 * staffer says so. A re-run skips the cards this page already settled. The
 * page repaints once, when a run that certified something ends. While
 * anything is in flight every other button waits, so the page never sends two
 * lookups at once.
 *
 * Undo is per card and nothing else: a single check's toast, or the line a
 * "Check all" leaves on each row it certified. There is no Undo for a whole
 * departure, so one wrong tap can never uncertify a boat.
 */
export function AgencyCheckHost({
  action,
  addListedAction,
  offersAt = "row",
  toastPlacement = "fixed",
  pauseMs = AGENCY_CHECK_QUEUE_PAUSE_MS,
  locale,
  timeZone,
  children,
}: {
  /** The shop's language and zone, for the time of a card's last check. */
  locale: string;
  timeZone: string;
  action: AgencyCheckHostAction;
  /** Without it, a match's other cards are not offered. */
  addListedAction?: AgencyListedHostAction;
  offersAt?: "row" | "slot";
  /** "inline" keeps a match's Undo in the page's flow, under the card, where the record has room for it. */
  toastPlacement?: "fixed" | "inline";
  /** The pause between two lookups of a "Check all"; a test shortens it. */
  pauseMs?: number;
  children: ReactNode;
}) {
  const t = useStaffTranslations();
  const hasExtension = useCertCheckExtension();
  const { toast, cards, states, busy, checkOne, undo, queue, runAll, stopAll, addListed } =
    useAgencyChecks({ action, addListedAction, pauseMs });
  const when = useCallback(
    (iso: string) => formatDateTimeTz(new Date(iso), locale, timeZone),
    [locale, timeZone],
  );
  const value = useMemo<HostValue>(
    () => ({
      hasExtension,
      when,
      cards,
      states,
      busy,
      checkOne,
      undo,
      queue,
      runAll,
      stopAll,
      addListed,
      offersAt,
    }),
    [
      hasExtension,
      when,
      cards,
      states,
      busy,
      checkOne,
      undo,
      queue,
      runAll,
      stopAll,
      addListed,
      offersAt,
    ],
  );
  return (
    <HostContext.Provider value={value}>
      {children}
      {toast ? (
        <UndoToast
          key={toast.key}
          message={agencyCheckMatchedText(toast.result, t, toast.card.agency)}
          action={() => undo(toast.card)}
          fields={{}}
          pendingLabel={t("words.busy.undoing")}
          undoLabel={t("shared.undoToast.undo")}
          dismissLabel={t("shared.undoToast.dismiss")}
          placement={toastPlacement}
        />
      ) : null}
    </HostContext.Provider>
  );
}

/**
 * **Where a page that is not a list of rows puts a match's other cards** (layer 3, D8): Today draws
 * it under its Needs you list, because a row whose card the check certified leaves that list on the
 * refresh that follows.
 */
export function AgencyListedOffersSlot({ shopSlug }: { shopSlug: string }) {
  const host = useAgencyCheckHost();
  const t = useStaffTranslations();
  if (host?.offersAt !== "slot") return null;
  const offered = Object.values(host.cards).flatMap((card) => {
    const offers = agencyListedOffers(host.states[card.certificationId]);
    return offers ? [{ card, offers }] : [];
  });
  if (offered.length === 0) return null;
  return (
    <div className="mt-3" data-agency-listed-offers="">
      {offered.map(({ card, offers }) => {
        // The name is a link inside the sentence, wherever the language puts it.
        const [before, after = ""] = t("divers.certifications.agencyCheck.listed.leadFor", {
          agency: t(AGENCY_KEYS[card.agency]),
          name: "{name}",
        }).split("{name}");
        return (
          <AgencyListedOffer
            key={card.certificationId}
            lead={
              <>
                {before}
                <Link href={shopPath(shopSlug, "divers", card.personId)} className={proseLinkClass}>
                  {card.fullName}
                </Link>
                {after}
              </>
            }
            offers={offers}
            add={(kinds) => host.addListed(card, kinds)}
          />
        );
      })}
    </div>
  );
}
