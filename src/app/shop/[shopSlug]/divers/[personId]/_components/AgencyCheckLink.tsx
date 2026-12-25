import { agencyLinkLabel } from "@/app/shop/[shopSlug]/_components/agency-check/agency-check-words";
import { buttonClass } from "@/components/ui/button";
import type { CertificationAgency } from "@/db/schema";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type {
  AgencyCheckLast,
  AgencyCheckMissing,
  AgencyCheckQuery,
  AgencyListedKind,
} from "@/lib/certifications/agency-check";
import type { AgencyCheckResult, AgencyListedAddResult } from "../agency-check-actions";
import { AgencyCheck } from "./AgencyCheck";

/**
 * "Check with SSI": the agency's own public verification page, in a new tab,
 * beside a card that is waiting for somebody to confirm it. DiveDay's servers
 * never call the agency (H-20261007-request-supported-c-card). Renders nothing for an agency with no lookup
 * (`src/features/certifications/agency-verification.ts`). The words say what the far side is
 * (`agencyLinkLabel`): a portal with gaps is "searched", and a member sign-in
 * is named before the staffer meets the login form.
 *
 * A level card passes `check`, and then the same words become a button when
 * the DiveDay browser extension is in this browser: the extension reads the
 * agency's page from the staffer's own browser and a match certifies the card
 * (H-20261008-cert-check-extension, `AgencyCheck`). Without the extension it is still this link.
 */
export function AgencyCheckLink({
  agency,
  t,
  check,
}: {
  agency: CertificationAgency;
  t: StaffTranslator;
  check?: {
    certificationId: string;
    /** A nitrox or specialty card, with its kind: it posts its table and words its button by kind. */
    card?: { type: "nitrox" | "specialty"; kind: AgencyListedKind };
    awaiting: boolean;
    query: AgencyCheckQuery | null;
    /** The shop's switch keeps this agency's check off (H-20261014-padi-divechek): say so beside the link. */
    switchedOff?: boolean;
    /** What the record lacks for the agency's form, said in the button's place (extension-certs-11). */
    missing?: AgencyCheckMissing | null;
    /** The card's last check short of a match, until it is checked again. */
    lastCheck?: AgencyCheckLast | null;
    /** The diver as the record names them. */
    diverName: string;
    /** The shop's language and zone, for the time of the last check. */
    locale: string;
    timeZone: string;
    action: (previous: AgencyCheckResult, formData: FormData) => Promise<AgencyCheckResult>;
    /** Files the page's other cards the staffer ticked, after a match (layer 3). */
    addListed?: (
      previous: AgencyListedAddResult,
      formData: FormData,
    ) => Promise<AgencyListedAddResult>;
  };
}) {
  const link = agencyLinkLabel(t, agency);
  if (!link) return null;
  if (!check) {
    return (
      <span className="flex">
        <a
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass({
            variant: "link",
            size: "sm",
            flush: true,
            className: "mt-1",
          })}
        >
          {link.label}
        </a>
      </span>
    );
  }
  return (
    <AgencyCheck
      card={{
        certificationId: check.certificationId,
        cardType: check.card?.type,
        kind: check.card?.kind,
        query: check.query,
        fullName: check.diverName,
        lastCheck: check.lastCheck,
      }}
      missing={
        check.missing
          ? {
              text: t("divers.certifications.agencyCheck.missing", {
                agency: t(AGENCY_KEYS[agency]),
                identity: check.missing,
              }),
              href: "#diver-date-of-birth",
            }
          : null
      }
      awaiting={check.awaiting}
      action={check.action}
      addListed={check.addListed}
      agencyLink={link}
      offNote={check.switchedOff ? t("shared.padiChecksOff") : undefined}
      locale={check.locale}
      timeZone={check.timeZone}
    />
  );
}
