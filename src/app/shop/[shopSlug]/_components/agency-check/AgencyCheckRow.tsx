// i18n-exempt-file: every visible label arrives as an already-translated prop.
"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, FormStatus } from "@/components/ui/form";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { agencyListedOffers, useAgencyCheckHost } from "./AgencyCheckHost";
import { AgencyListedOffer } from "./AgencyListedOffer";
import {
  agencyCheckEvidence,
  agencyCheckLastText,
  agencyCheckLink,
  agencyCheckMatchedText,
  agencyCheckMissedName,
  agencyCheckOutcomeText,
  agencyCheckSendsToAgency,
} from "./agency-check-outcome";

const LINK_BUTTON = buttonClass({
  variant: "link",
  size: "sm",
  flush: true,
  className: "disabled:cursor-progress disabled:opacity-70",
});

/**
 * **"Check with <agency>" on one diver's row** — a departure's Trip page, or a
 * "certification pending" row on Today (H-20261008-cert-check-extension).
 *
 * Draws nothing without the DiveDay browser extension: the row's own door to
 * the diver's record is the way to the card then, as it always was. With it,
 * each card the extension can check gets the diver record's own button, and
 * the row keeps what the check came to — the agency's words when it was
 * anything short of a match, with the link to the agency's own page where it
 * answered, or, for a card a departure's "Check all" certified, that card's
 * own Undo.
 *
 * Every state lives in `AgencyCheckHost`, above the rows, because the row
 * re-renders without a card the moment it is certified.
 */
export function AgencyCheckRow({
  personId,
  cards,
  align = "start",
}: {
  personId: string;
  /** This diver's cards the extension can check now (`listAgencyCheckableCards`). */
  cards: readonly AgencyCheckableCard[];
  /** `end` in a Today row's fix slot, where the control sits at the row's edge. */
  align?: "start" | "end";
}) {
  const host = useAgencyCheckHost();
  if (!host) return null;
  const pendingIds = new Set(cards.map((card) => card.certificationId));
  // The cards still waiting, then any this page checked that have since
  // settled and left the list: their outcome, or their Undo, stays.
  const shown = [
    ...cards,
    ...Object.values(host.cards).filter(
      (card) =>
        card.personId === personId &&
        !pendingIds.has(card.certificationId) &&
        host.states[card.certificationId] !== undefined,
    ),
  ];
  if (shown.length === 0) return null;
  const items = shown.map((card) => (
    <AgencyCheckRowItem
      key={card.certificationId}
      card={card}
      pending={pendingIds.has(card.certificationId)}
      align={align}
    />
  ));
  return <div className={align === "end" ? "flex flex-col items-end" : "mt-1"}>{items}</div>;
}

/** One card's check on the row: its button, what it came to, and the step after. */
function AgencyCheckRowItem({
  card,
  pending,
  align,
}: {
  card: AgencyCheckableCard;
  /** Still waiting for a check, so its button is offered. */
  pending: boolean;
  align: "start" | "end";
}) {
  const host = useAgencyCheckHost();
  // "Try another spelling": open, and the two names as the staffer is typing them.
  const [respelling, setRespelling] = useState(false);
  const [names, setNames] = useState({
    firstName: card.query.firstName,
    lastName: card.query.lastName,
  });
  if (!host) return null;
  const copy = host.copies[card.agency];
  const state = host.states[card.certificationId];
  const settled = state?.phase === "settled" ? state : null;
  const match =
    settled?.result?.ok === true && settled.result.verdict === "match" ? settled.result : null;
  // The agency's page answered, short of a match (or came back without this
  // diver on it), asked whether the staffer is human, or has changed: the
  // next step is the staffer on the agency's own page, so the link takes the
  // button's place rather than standing under it with the same words. A check
  // that came back with no page keeps the button, for another try.
  const answered = settled ? agencyCheckSendsToAgency(settled.result, settled.failure) : false;
  const showButton = host.hasExtension && pending && match === null && !answered && copy;
  const outcome =
    settled && copy
      ? agencyCheckOutcomeText(
          settled.result,
          settled.failure,
          copy,
          `${card.query.firstName} ${card.query.lastName}`,
        )
      : null;
  const evidence = settled ? agencyCheckEvidence(settled.result) : null;
  // A "Check all" leaves each certified card its own Undo on the row; a
  // single check's Undo is its toast.
  const rowUndo = match && settled?.via === "all" ? match : null;
  // The page's other cards for this diver, under the row; never while a
  // "Check all" is still running, which nothing interrupts.
  const offers =
    host.offersAt === "row" && host.queue.phase !== "running" ? agencyListedOffers(state) : null;
  // What the card's last check came to, by whom and when, until this page checks it again.
  const lastChecked =
    !state && card.lastCheck && copy
      ? agencyCheckLastText(
          card.lastCheck,
          host.when(card.lastCheck.at),
          copy,
          `${card.query.firstName} ${card.query.lastName}`,
        )
      : null;
  // The agency's page under every outcome, or PADI's sign-in when that is the step.
  const link =
    copy && settled
      ? agencyCheckLink(settled.failure, { href: copy.href, label: copy.link }, copy)
      : null;
  // Nobody by this name, or someone by it with another birth date: the agency
  // may hold the name another way ("Robert" for "Bob", both surnames).
  const missedName =
    host.hasExtension && pending && settled !== null && agencyCheckMissedName(settled.result);
  if (!copy || (!showButton && !outcome && !rowUndo && !offers && !lastChecked)) return null;
  return (
    <div
      data-agency-check={card.certificationId}
      className={align === "end" ? "flex flex-col items-end" : undefined}
    >
      {showButton ? (
        <button
          type="button"
          onClick={() => host.checkOne(card)}
          disabled={host.busy}
          aria-busy={state?.phase === "checking"}
          className={LINK_BUTTON}
        >
          {state?.phase === "checking"
            ? copy.checking
            : card.kind
              ? copy.checkKind[card.kind]
              : copy.check}
        </button>
      ) : null}
      {outcome && settled ? (
        // The page's words and the agency's link are for the desk; a printed
        // roster draws no host, so it carries the card's state only.
        <div className="mt-1 text-sm">
          <FormStatus tone={settled.result && !settled.result.ok ? "danger" : "warning"}>
            {outcome}
          </FormStatus>
          {evidence ? <span className="mt-1 block italic">{evidence}</span> : null}
          {link ? (
            <a href={link.href} target="_blank" rel="noopener noreferrer" className={LINK_BUTTON}>
              {link.label}
            </a>
          ) : null}
          {missedName && !respelling ? (
            <span className="flex">
              <button
                type="button"
                onClick={() => setRespelling(true)}
                disabled={host.busy}
                className={LINK_BUTTON}
              >
                {copy.anotherSpelling}
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      {missedName && respelling ? (
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setRespelling(false);
            host.checkOne(card, {
              firstName: names.firstName.trim(),
              lastName: names.lastName.trim(),
            });
          }}
        >
          <label className="text-sm">
            <span className="block text-muted">{copy.givenName}</span>
            <input
              className={controlClass}
              required
              maxLength={100}
              value={names.firstName}
              onChange={(event) => setNames({ ...names, firstName: event.target.value })}
            />
          </label>
          <label className="text-sm">
            <span className="block text-muted">{copy.familyName}</span>
            <input
              className={controlClass}
              required
              maxLength={100}
              value={names.lastName}
              onChange={(event) => setNames({ ...names, lastName: event.target.value })}
            />
          </label>
          <button
            type="submit"
            disabled={host.busy}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {copy.checkAgain}
          </button>
        </form>
      ) : null}
      {lastChecked ? <p className="mt-1 text-sm text-muted">{lastChecked}</p> : null}
      {rowUndo ? (
        <form
          action={() => host.undo(card)}
          className="flex flex-wrap items-center gap-x-3 text-sm"
        >
          <span className="text-success-strong">{agencyCheckMatchedText(rowUndo, copy)}</span>
          <SubmitButton pendingLabel={copy.undoPending} className={LINK_BUTTON}>
            {copy.undo}
          </SubmitButton>
        </form>
      ) : null}
      {offers ? (
        <AgencyListedOffer
          lead={copy.listedLead}
          offers={offers}
          copy={copy}
          add={(kinds) => host.addListed(card, kinds)}
        />
      ) : null}
    </div>
  );
}
