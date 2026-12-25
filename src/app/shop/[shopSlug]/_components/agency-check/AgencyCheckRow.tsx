"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, FormStatus } from "@/components/ui/form";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { useAgencyCheckHost } from "./AgencyCheckHost";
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
import {
  type AgencyCheckCardState,
  type AgencyCheckNames,
  agencyListedOffers,
} from "./agency-check-state";
import { agencyCheckButtonText, agencyLinkLabel } from "./agency-check-words";

const LINK_BUTTON = buttonClass({
  variant: "link",
  size: "sm",
  flush: true,
  className: "disabled:cursor-progress disabled:opacity-70",
});

/**
 * **"Check with <agency>" on one diver's row** — a departure's Trip page, or a "certification
 * pending" row on Today (H-20261008-cert-check-extension). Draws nothing without the DiveDay
 * browser extension: the row's own door to the diver's record is the way to the card then, as it
 * always was.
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

function AgencyCheckRowItem({
  card,
  pending,
  align,
}: {
  card: AgencyCheckableCard;
  pending: boolean;
  align: "start" | "end";
}) {
  const host = useAgencyCheckHost();
  const t = useStaffTranslations();
  // The names last tried by hand, so a second miss opens on them.
  const [typed, setTyped] = useState<AgencyCheckNames | null>(null);
  if (!host) return null;
  const { agency } = card;
  const state = host.states[card.certificationId];
  const settled = state?.phase === "settled" ? state : null;
  const match =
    settled?.result?.ok === true && settled.result.verdict === "match" ? settled.result : null;
  // The agency's page answered, short of a match (or came back without this diver on it), asked
  // whether the staffer is human, or has changed: the next step is the staffer on the agency's own
  // page, so the link takes the button's place rather than standing under it with the same words.
  const answered = settled ? agencyCheckSendsToAgency(settled.result, settled.failure) : false;
  const showButton = host.hasExtension && pending && match === null && !answered;
  const name = `${card.query.firstName} ${card.query.lastName}`;
  const outcome = settled
    ? agencyCheckOutcomeText(t, agency, settled.result, settled.failure, name)
    : null;
  // A "Check all" leaves each certified card its own Undo on the row; a
  // single check's Undo is its toast.
  const rowUndo = match && settled?.via === "all" ? match : null;
  // The page's other cards for this diver, under the row; never while a
  // "Check all" is still running, which nothing interrupts.
  const offers =
    host.offersAt === "row" && host.queue.phase !== "running" ? agencyListedOffers(state) : null;
  // What the card's last check came to, by whom and when, until this page checks it again.
  const lastChecked =
    !state && card.lastCheck
      ? agencyCheckLastText(t, agency, card.lastCheck, host.when(card.lastCheck.at), name)
      : null;
  // Nobody by this name, or someone by it with another birth date: the agency
  // may hold the name another way ("Robert" for "Bob", both surnames).
  const missedName =
    host.hasExtension && pending && settled !== null && agencyCheckMissedName(settled.result);
  if (!showButton && !outcome && !rowUndo && !offers && !lastChecked) return null;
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
            ? t("divers.certifications.agencyCheck.checking", { agency: t(AGENCY_KEYS[agency]) })
            : agencyCheckButtonText(t, agency, card.kind)}
        </button>
      ) : null}
      {outcome && settled ? (
        <CheckOutcome
          card={card}
          settled={settled}
          outcome={outcome}
          spelling={missedName ? (typed ?? card.query) : null}
          onSpelling={(names) => {
            setTyped(names);
            host.checkOne(card, names);
          }}
        />
      ) : null}
      {lastChecked ? <p className="mt-1 text-sm text-muted">{lastChecked}</p> : null}
      {rowUndo ? (
        <form
          action={() => host.undo(card)}
          className="flex flex-wrap items-center gap-x-3 text-sm"
        >
          <span className="text-success-strong">{agencyCheckMatchedText(rowUndo, t, agency)}</span>
          <SubmitButton pendingLabel={t("words.busy.undoing")} className={LINK_BUTTON}>
            {t("shared.undoToast.undo")}
          </SubmitButton>
        </form>
      ) : null}
      {offers ? (
        <AgencyListedOffer
          lead={t("divers.certifications.agencyCheck.listed.lead", {
            agency: t(AGENCY_KEYS[agency]),
          })}
          offers={offers}
          add={(kinds) => host.addListed(card, kinds)}
        />
      ) : null}
    </div>
  );
}

/**
 * What a check came to, short of a match: its sentence, the agency's own words, the way to the
 * agency's page, and another spelling where the name was missed. A printed roster draws no host, so
 * it carries the card's state only.
 */
function CheckOutcome({
  card,
  settled,
  outcome,
  spelling,
  onSpelling,
}: {
  card: AgencyCheckableCard;
  settled: Extract<AgencyCheckCardState, { phase: "settled" }>;
  outcome: string;
  /** The names "Try another spelling" opens on, or null where the name was not missed. */
  spelling: AgencyCheckNames | null;
  onSpelling: (names: AgencyCheckNames) => void;
}) {
  const busy = useAgencyCheckHost()?.busy ?? false;
  const t = useStaffTranslations();
  const [respelling, setRespelling] = useState(false);
  const evidence = agencyCheckEvidence(settled.result);
  // The agency's page under every outcome, or PADI's sign-in when that is the step.
  const page = agencyLinkLabel(t, card.agency);
  const link = page ? agencyCheckLink(settled.failure, page, t) : null;
  return (
    <>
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
        {spelling && !respelling ? (
          <span className="flex">
            <button
              type="button"
              onClick={() => setRespelling(true)}
              disabled={busy}
              className={LINK_BUTTON}
            >
              {t("divers.certifications.agencyCheck.anotherSpelling")}
            </button>
          </span>
        ) : null}
      </div>
      {spelling && respelling ? (
        <SpellingForm names={spelling} busy={busy} onSubmit={onSpelling} />
      ) : null}
    </>
  );
}

function SpellingForm({
  names,
  busy,
  onSubmit,
}: {
  names: AgencyCheckNames;
  busy: boolean;
  onSubmit: (names: AgencyCheckNames) => void;
}) {
  const t = useStaffTranslations();
  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const typed = new FormData(event.currentTarget);
        onSubmit({
          firstName: String(typed.get("firstName")).trim(),
          lastName: String(typed.get("lastName")).trim(),
        });
      }}
    >
      <label className="text-sm">
        <span className="block text-muted">{t("divers.certifications.agencyCheck.givenName")}</span>
        <input
          name="firstName"
          className={controlClass}
          required
          maxLength={100}
          defaultValue={names.firstName}
        />
      </label>
      <label className="text-sm">
        <span className="block text-muted">
          {t("divers.certifications.agencyCheck.familyName")}
        </span>
        <input
          name="lastName"
          className={controlClass}
          required
          maxLength={100}
          defaultValue={names.lastName}
        />
      </label>
      <button
        type="submit"
        disabled={busy}
        className={buttonClass({ variant: "secondary", size: "sm" })}
      >
        {t("divers.certifications.agencyCheck.checkAgain")}
      </button>
    </form>
  );
}
