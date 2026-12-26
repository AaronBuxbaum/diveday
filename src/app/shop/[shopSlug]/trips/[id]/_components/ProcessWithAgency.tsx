"use client";

import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { requestProcessing, useCertCheckExtension } from "@/components/useCertCheckExtension";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type {
  ExtensionFailureReason,
  ProcessingAgency,
  ProcessingQuery,
} from "@/lib/certifications/cert-check-extension";
import { keysOf } from "@/lib/platform/typed-record";

const AGENCY_OUTCOME_KEYS = {
  padi: {
    manual_opened: "trips.roster.processOpened.padi",
    signed_out: "trips.roster.processSignedOut.padi",
  },
  ssi: {
    manual_opened: "trips.roster.processOpened.ssi",
    signed_out: "trips.roster.processSignedOut.ssi",
  },
} as const;

const OUTCOME_KEYS = {
  no_access: "divers.certifications.agencyCheck.noAccess",
  extension_reloaded: "divers.certifications.agencyCheck.extensionReloaded",
} as const;

function outcomeKey(reason: ExtensionFailureReason, agency: ProcessingAgency) {
  if (reason === "manual_opened" || reason === "signed_out") {
    return AGENCY_OUTCOME_KEYS[agency][reason];
  }
  const known = keysOf(OUTCOME_KEYS).find((candidate) => candidate === reason);
  return known ? OUTCOME_KEYS[known] : "trips.roster.processFailed";
}

/**
 * "Process with PADI" or SSI, above the card's "Mark sent": drawn only with the browser extension here. It
 * opens the agency's page and fills in the student; the staffer submits there, and marks it sent.
 */
export function ProcessWithAgency({
  query,
  certificationId,
  agency,
}: {
  query: ProcessingQuery;
  certificationId: string;
  agency: string;
}) {
  const t = useStaffTranslations();
  const hasExtension = useCertCheckExtension();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState<ExtensionFailureReason | null>(null);
  if (!hasExtension) return null;

  async function start() {
    setAsking(true);
    setReason(null);
    setReason(await requestProcessing(query, () => focusMarkSent(certificationId)));
    setAsking(false);
  }

  return (
    <div className="mt-3">
      <TapButton
        onClick={start}
        disabled={asking}
        aria-busy={asking}
        className={buttonClass({ variant: "secondary", size: "sm" })}
      >
        {t(asking ? "trips.roster.processOpening" : "trips.roster.processWith", { agency })}
      </TapButton>
      {reason ? (
        <span className="mt-1 block">
          <FormStatus tone={reason === "manual_opened" ? "neutral" : "warning"}>
            {t(outcomeKey(reason, query.agency), { agency })}
          </FormStatus>
        </span>
      ) : null}
    </div>
  );
}

function focusMarkSent(certificationId: string) {
  const form = document.querySelector<HTMLElement>(
    `[data-mark-processed="${CSS.escape(certificationId)}"]`,
  );
  form?.scrollIntoView({ block: "center" });
  form?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
}
