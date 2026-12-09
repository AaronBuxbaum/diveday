// i18n-exempt-file: every visible label arrives as an already-translated prop.
"use client";

import { useMemo } from "react";
import {
  AgencyCheckHost,
  type AgencyCheckHostAction,
  type AgencyListedHostAction,
} from "@/app/shop/[shopSlug]/_components/agency-check/AgencyCheckHost";
import { AgencyCheckRow } from "@/app/shop/[shopSlug]/_components/agency-check/AgencyCheckRow";
import type { AgencyCheckAgencyCopy } from "@/app/shop/[shopSlug]/_components/agency-check/agency-check-copy";
import { buttonClass } from "@/components/ui/button";
import { useCertCheckExtension } from "@/components/useCertCheckExtension";
import type {
  AgencyCheckLast,
  AgencyCheckQuery,
  AgencyListedKind,
} from "@/lib/certifications/agency-check";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import type { AgencyCheckResult, AgencyListedAddResult } from "../agency-check-actions";

const LINK_CLASS = buttonClass({ variant: "link", size: "sm", flush: true, className: "mt-1" });

/**
 * **"Check with SSI" on one card of the diver record**
 * (H-20261008-cert-check-extension).
 *
 * Without the extension this is the agency's page in a new tab. With it, the
 * card is a row of `AgencyCheckHost`, the same state machine and outcome view
 * as a departure's Divers tab and Today: the button, what the agency's page
 * showed, the link or PADI's sign-in as the next step, "Try another
 * spelling", the card's last check, a match's other cards and its Undo.
 *
 * Like `MarkCertifiedControl`, it renders for a card that has just been
 * certified too, because the host keeps the outcome and the toast's Undo
 * through the re-render that settles the card.
 */
export function AgencyCheck({
  card,
  awaiting,
  action,
  addListed,
  copy,
  offNote,
  missing,
  locale,
  timeZone,
}: {
  card: {
    certificationId: string;
    /** The table a nitrox or specialty card is in, and its kind; absent for a level card. */
    cardType?: "nitrox" | "specialty";
    kind?: AgencyListedKind;
    /** The lookup the extension types, or null when this card cannot be checked. */
    query: AgencyCheckQuery | null;
    /** The diver's whole name, for the second reading of a name of three or more words. */
    fullName: string;
    lastCheck?: AgencyCheckLast | null;
  };
  /** The card is still waiting for somebody to confirm it. */
  awaiting: boolean;
  /** `agencyCheckAction` bound to this shop and diver, on the server. */
  action: (previous: AgencyCheckResult, formData: FormData) => Promise<AgencyCheckResult>;
  /** `addAgencyListedCardsAction` bound to this shop and diver: the page's other cards. */
  addListed?: (
    previous: AgencyListedAddResult,
    formData: FormData,
  ) => Promise<AgencyListedAddResult>;
  copy: AgencyCheckAgencyCopy;
  /** The shop's switch keeps this agency's check off (H-20261014-padi-divechek): who can turn it on. */
  offNote?: string;
  /** "Add a birth date to check with NAUI", and where to add it: the record lacks what the lookup types. */
  missing?: { text: string; href: string } | null;
  locale: string;
  timeZone: string;
}) {
  const hasExtension = useCertCheckExtension();
  const { query } = card;
  const checkable = useMemo<AgencyCheckableCard | null>(
    () =>
      query
        ? {
            certificationId: card.certificationId,
            cardType: card.cardType,
            kind: card.kind,
            // The record's actions are bound to this diver already; the
            // card stands in for the person the host's rows are keyed by.
            personId: card.certificationId,
            fullName: card.fullName,
            agency: query.agency,
            query,
            lastCheck: card.lastCheck ?? null,
          }
        : null,
    [query, card.certificationId, card.cardType, card.kind, card.fullName, card.lastCheck],
  );
  const agency = query?.agency;
  const copies = useMemo(() => (agency ? { [agency]: copy } : {}), [agency, copy]);
  const hostAction = useMemo<AgencyCheckHostAction>(
    () => (_person, previous, formData) => action(previous, formData),
    [action],
  );
  const hostAddListed = useMemo<AgencyListedHostAction | undefined>(
    () => (addListed ? (_person, previous, formData) => addListed(previous, formData) : undefined),
    [addListed],
  );

  const link = (
    <span className="flex">
      <a href={copy.href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
        {copy.link}
      </a>
    </span>
  );
  if (!checkable) {
    if (!awaiting) return null;
    return (
      <>
        {link}
        {hasExtension && offNote ? (
          <span className="mt-1 block text-sm text-muted">{offNote}</span>
        ) : null}
        {hasExtension && missing ? (
          <a href={missing.href} className={`${LINK_CLASS} block text-sm`}>
            {missing.text}
          </a>
        ) : null}
      </>
    );
  }
  return (
    <AgencyCheckHost
      action={hostAction}
      addListedAction={hostAddListed}
      copies={copies}
      toastPlacement="inline"
      locale={locale}
      timeZone={timeZone}
    >
      {awaiting && !hasExtension ? link : null}
      <AgencyCheckRow personId={checkable.personId} cards={awaiting ? [checkable] : []} />
    </AgencyCheckHost>
  );
}
