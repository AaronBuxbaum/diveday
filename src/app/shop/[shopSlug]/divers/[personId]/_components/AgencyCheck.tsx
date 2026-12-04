// i18n-exempt-file: every visible label arrives as an already-translated prop.
"use client";

import { useState } from "react";
import {
  AgencyListedOffer,
  agencyListedForm,
} from "@/app/shop/[shopSlug]/_components/agency-check/AgencyListedOffer";
import type { AgencyCheckCopy } from "@/app/shop/[shopSlug]/_components/agency-check/agency-check-copy";
import {
  type AgencyCheckFailure,
  agencyCheckEvidence,
  agencyCheckFailure,
  agencyCheckForm,
  agencyCheckLink,
  agencyCheckMatchedText,
  agencyCheckMissedName,
  agencyCheckOutcomeText,
  agencyCheckSendsToAgency,
} from "@/app/shop/[shopSlug]/_components/agency-check/agency-check-outcome";
import { reportFailedCheck } from "@/app/shop/[shopSlug]/_components/agency-check/report-failed-check";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { controlClass, FormStatus } from "@/components/ui/form";
import {
  focusCardAfterSsi,
  requestAgencyPage,
  useCertCheckExtension,
} from "@/components/useCertCheckExtension";
import { type AgencyCheckQuery, alternateNameSplit } from "@/lib/agency-check";
import type { AgencyCheckResult, AgencyListedAddResult } from "../agency-check-actions";

export type { AgencyCheckCopy };

const LINK_CLASS = buttonClass({
  variant: "link",
  size: "sm",
  flush: true,
  busy: true,
  className: "mt-1",
});

/**
 * **"Check with SSI", done for the staffer when the DiveDay extension is here**
 * (H-20261008-cert-check-extension).
 *
 * Without the extension this is exactly the link it always was: the agency's
 * page in a new tab. With it, the same words become a button. The extension
 * looks the diver up on the agency's page in the background and hands back the
 * page's text; `agencyCheckAction` decides on the server whether that page
 * names this diver at this level, and certifies the card if it does. Every
 * other answer writes nothing and says what the agency's page showed. When
 * the next step is the agency's own page (it answered short of a match, asks
 * whether the staffer is human, has changed, or is not one this copy checks),
 * its link takes the button's place; a page that could not be read, or a
 * signed-out PADI, keeps the button for another try, with the link beside it.
 *
 * Like `MarkCertifiedControl`, it renders for a card that has just been
 * certified too, drawing nothing but the toast, because the toast's Undo has
 * to outlive the re-render that settles the row.
 */
export function AgencyCheck({
  href,
  query,
  certificationId,
  cardType,
  awaiting,
  action,
  addListed,
  copy,
  offNote,
  missing,
  lastChecked,
  fullName,
}: {
  href: string;
  /** The lookup the extension types, or null when this card cannot be checked. */
  query: AgencyCheckQuery | null;
  certificationId: string;
  /** The table a nitrox or specialty card is in (issue #2592); absent for a level card. */
  cardType?: "nitrox" | "specialty";
  /** The card is still waiting for somebody to confirm it. */
  awaiting: boolean;
  /** `agencyCheckAction` bound to this shop and diver, on the server. */
  action: (previous: AgencyCheckResult, formData: FormData) => Promise<AgencyCheckResult>;
  /** `addAgencyListedCardsAction` bound to this shop and diver: the page's other cards (layer 3). */
  addListed?: (
    previous: AgencyListedAddResult,
    formData: FormData,
  ) => Promise<AgencyListedAddResult>;
  copy: AgencyCheckCopy;
  /**
   * "PADI checks are off for this shop…": said under the link when the
   * extension is here but the shop's switch keeps this agency's check off
   * (H-20261014-padi-divechek), so a staffer with the extension knows why there is no button.
   */
  offNote?: string;
  /** "Add a birth date to check with NAUI", and where to add it: the record lacks what the lookup types. */
  missing?: { text: string; href: string } | null;
  /** "Last checked with NAUI … by Ana. NAUI has no match…": the card's last check short of a match. */
  lastChecked?: string | null;
  /** The diver's whole name, for the second reading of a name of three or more words. */
  fullName?: string;
}) {
  const hasExtension = useCertCheckExtension();
  const [result, setResult] = useState<AgencyCheckResult>(null);
  const [judging, setJudging] = useState(false);
  const [asking, setAsking] = useState(false);
  // "Try another spelling": open, and the two names as the staffer is typing them.
  const [respelling, setRespelling] = useState(false);
  const [names, setNames] = useState({
    firstName: query?.firstName ?? "",
    lastName: query?.lastName ?? "",
  });
  const [failure, setFailure] = useState<AgencyCheckFailure>(null);
  // The page the server judged, kept so a ticked offer posts the same text
  // and the server can judge it again.
  const [pageText, setPageText] = useState("");
  // Once the offer's cards are filed the page's text is dropped (S5); the
  // offer stays, saying so.
  const [listedAdded, setListedAdded] = useState(false);
  const busy = asking || judging;

  /** Post a form to the action, keeping what it said: the check, or the Undo. */
  async function post(formData: FormData): Promise<AgencyCheckResult> {
    setJudging(true);
    try {
      const answered = await action(result, formData);
      setResult(answered);
      return answered;
    } finally {
      setJudging(false);
    }
  }

  /**
   * One lookup and its verdict. A name of three or more words that the page
   * did not find is looked up once more with the rest of the name as the
   * family name (extension-certs-10), unless the staffer typed the names.
   */
  async function check(typed?: { firstName: string; lastName: string }) {
    if (!query) return;
    setFailure(null);
    const tries = typed
      ? [typed]
      : [null, alternateNameSplit(fullName ?? "")].filter((each) => each !== undefined);
    for (const [index, spelling] of tries.entries()) {
      if (index > 0 && !spelling) break;
      setAsking(true);
      const reply = await requestAgencyPage(spelling ? { ...query, ...spelling } : query, () =>
        focusCardAfterSsi(certificationId),
      );
      setAsking(false);
      if (!reply.ok) {
        reportFailedCheck(query.agency, reply);
        setFailure(agencyCheckFailure(reply.reason));
        return;
      }
      setPageText(reply.pageText);
      setListedAdded(false);
      const answered = await post(
        agencyCheckForm(certificationId, reply.pageText, {
          cardType,
          ...(spelling ? { names: spelling } : {}),
        }),
      );
      if (!agencyCheckMissedName(answered)) return;
    }
  }

  // The agency's page, or PADI's sign-in when that is the step (extension-certs-08).
  const linked = agencyCheckLink(failure, { href, label: copy.link }, copy);
  const link = (
    // buttonClass owns the target's size and inline-flex centering; this row
    // keeps that target below the credential instead of running into its text.
    <span className="flex">
      <a href={linked.href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
        {linked.label}
      </a>
    </span>
  );
  const match = result?.ok && result.verdict === "match" ? result : null;
  const undo = match?.undo;
  const evidence = agencyCheckEvidence(result);
  const outcome = agencyCheckOutcomeText(
    result,
    failure,
    copy,
    query ? `${query.firstName} ${query.lastName}` : "",
  );
  const sendsToAgency = agencyCheckSendsToAgency(result, failure);

  return (
    <>
      {!awaiting ? null : hasExtension && query && !sendsToAgency ? (
        <span className="flex">
          <button
            type="button"
            onClick={() => void check()}
            disabled={busy}
            aria-busy={busy}
            className={LINK_CLASS}
          >
            {busy ? copy.checking : copy.check}
          </button>
        </span>
      ) : hasExtension && query && outcome ? null : (
        link
      )}
      {awaiting && hasExtension && !query && offNote ? (
        <span className="mt-1 block text-sm text-muted">{offNote}</span>
      ) : null}
      {awaiting && hasExtension && !query && missing ? (
        <a href={missing.href} className={`${LINK_CLASS} block text-sm`}>
          {missing.text}
        </a>
      ) : null}
      {awaiting && lastChecked && !result && !failure ? (
        <span className="mt-1 block text-sm text-muted">{lastChecked}</span>
      ) : null}
      {awaiting && outcome ? (
        <span className="mt-1 block">
          <FormStatus tone={result && !result.ok ? "danger" : "warning"}>{outcome}</FormStatus>
          {evidence ? <span className="mt-1 block italic">{evidence}</span> : null}
          {hasExtension && query ? link : null}
          {hasExtension && query && agencyCheckMissedName(result) && !respelling ? (
            <span className="flex">
              <button
                type="button"
                onClick={() => setRespelling(true)}
                disabled={busy}
                className={LINK_CLASS}
              >
                {copy.anotherSpelling}
              </button>
            </span>
          ) : null}
        </span>
      ) : null}
      {awaiting && hasExtension && query && respelling ? (
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setRespelling(false);
            void check({ firstName: names.firstName.trim(), lastName: names.lastName.trim() });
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
            disabled={busy}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {copy.checkAgain}
          </button>
        </form>
      ) : null}
      {match?.offers && addListed && (pageText || listedAdded) ? (
        <AgencyListedOffer
          lead={copy.listedLead}
          offers={match.offers}
          copy={copy}
          add={async (kinds) => {
            const added = await addListed(null, agencyListedForm(certificationId, pageText, kinds));
            if (added?.ok) {
              setListedAdded(true);
              setPageText("");
            }
            return added;
          }}
        />
      ) : null}
      {undo ? (
        <UndoToast
          message={match ? agencyCheckMatchedText(match, copy) : copy.matched}
          action={async (formData: FormData) => {
            await post(formData);
          }}
          fields={{
            certificationId: undo.certificationId,
            ...(cardType ? { cardType } : {}),
            intent: "undo",
          }}
          pendingLabel={copy.undoPending}
          undoLabel={copy.undo}
          dismissLabel={copy.dismiss}
          placement="inline"
        />
      ) : null}
    </>
  );
}
