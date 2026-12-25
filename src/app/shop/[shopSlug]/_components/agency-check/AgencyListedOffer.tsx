"use client";

import { type ReactNode, useId, useState } from "react";
import type {
  AgencyCheckOffer,
  AgencyListedAddResult,
} from "@/app/shop/[shopSlug]/divers/[personId]/agency-check-actions";
import { buttonClass } from "@/components/ui/button";
import { INSET_NOTE_BOX } from "@/components/ui/card";
import { ChoiceRow, FormStatus } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { AgencyListedKind } from "@/lib/certifications/agency-check";

/**
 * What a panel posts: `addAgencyListedCardsAction`, given the card the check matched, the page's
 * text the check judged, and the ticks.
 */
export function agencyListedForm(
  certificationId: string,
  pageText: string,
  kinds: readonly AgencyListedKind[],
): FormData {
  const formData = new FormData();
  formData.set("certificationId", certificationId);
  formData.set("pageText", pageText);
  for (const kind of kinds) formData.append("kind", kind);
  return formData;
}

/**
 * **"PADI also shows these certifications. Add them?"**: each ticked card is filed as pending for
 * a staffer's Mark certified, never certified from here.
 */
export function AgencyListedOffer({
  lead,
  offers,
  add,
}: {
  /** "PADI also shows these certifications. Add them? …", already filled in; on Today, with a link. */
  lead: ReactNode;
  offers: readonly AgencyCheckOffer[];
  add: (kinds: AgencyListedKind[]) => Promise<AgencyListedAddResult>;
}) {
  const [ticked, setTicked] = useState<ReadonlySet<AgencyListedKind>>(
    () => new Set(offers.map((offer) => offer.kind)),
  );
  const [phase, setPhase] = useState<"open" | "adding" | "added" | "failed">("open");
  const leadId = useId();
  const t = useStaffTranslations();

  if (phase === "added") {
    return (
      <div className="mt-2 text-sm">
        <FormStatus tone="success">
          {t("divers.certifications.agencyCheck.listed.added")}
        </FormStatus>
      </div>
    );
  }

  async function submit() {
    const kinds = offers.map((offer) => offer.kind).filter((kind) => ticked.has(kind));
    if (kinds.length === 0) return;
    setPhase("adding");
    let result: AgencyListedAddResult;
    try {
      result = await add(kinds);
    } catch {
      result = { ok: false };
    }
    setPhase(result?.ok ? "added" : "failed");
  }

  return (
    <fieldset
      aria-labelledby={leadId}
      className={`mt-2 ${INSET_NOTE_BOX} border border-border bg-surface-sunken`}
      data-agency-listed-offer=""
    >
      <p id={leadId}>{lead}</p>
      {offers.map((offer) => (
        <ChoiceRow
          key={offer.kind}
          type="checkbox"
          name="kind"
          value={offer.kind}
          checked={ticked.has(offer.kind)}
          disabled={phase === "adding"}
          onChange={(event) => {
            const checked = event.currentTarget.checked;
            setTicked((previous) => {
              const next = new Set(previous);
              if (checked) next.add(offer.kind);
              else next.delete(offer.kind);
              return next;
            });
          }}
        >
          {offer.words}
        </ChoiceRow>
      ))}
      <TapButton
        onClick={submit}
        disabled={phase === "adding" || ticked.size === 0}
        aria-busy={phase === "adding"}
        className={buttonClass({ variant: "secondary", size: "sm" })}
      >
        {phase === "adding"
          ? t("words.busy.adding")
          : t("divers.certifications.agencyCheck.listed.add")}
      </TapButton>
      {phase === "failed" ? (
        <div className="mt-1">
          <FormStatus tone="danger">
            {t("divers.certifications.agencyCheck.listed.failed")}
          </FormStatus>
        </div>
      ) : null}
    </fieldset>
  );
}
