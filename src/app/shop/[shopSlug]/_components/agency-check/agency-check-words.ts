import type { CertificationAgency } from "@/db/schema";
import {
  type AgencyVerificationPage,
  agencyVerificationPage,
} from "@/features/certifications/agency-verification";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import {
  AGENCY_CHECKS,
  type AgencyListedKind,
  type CheckableAgency,
  isCheckableAgency,
} from "@/lib/certifications/agency-check";

/**
 * **What a check is called, by agency** (H-20261008-cert-check-extension): the diver record's card,
 * a row on a departure's Trip page and a row on Today say the same thing about the same check.
 */

/**
 * What a check is called beside a card, by what the agency's far side is: a portal with gaps is
 * "searched", and a member sign-in is named before the staffer meets the login form.
 */
const LINK_KEYS = {
  check: "divers.certifications.checkWithAgency",
  search_portal: "divers.certifications.searchAgencyPortal",
  member_sign_in: "divers.certifications.checkWithAgencyMemberSignIn",
} as const satisfies Record<AgencyVerificationPage["kind"], StaffMessageKey>;

const KIND_KEYS = {
  nitrox: "shared.certificationSummary.nitrox",
  deep: "shared.readiness.specialties.deep",
  wreck: "shared.readiness.specialties.wreck",
  night: "shared.readiness.specialties.night",
  drysuit: "shared.readiness.specialties.drysuit",
  cavern: "shared.readiness.specialties.cavern",
} as const satisfies Record<AgencyListedKind, StaffMessageKey>;

/** The agency's link words ("Check with SSI") and its page, or null for an agency with no page. */
export function agencyLinkLabel(
  t: StaffTranslator,
  agency: CertificationAgency,
): { label: string; href: string } | null {
  const page = agencyVerificationPage(agency);
  if (!page) return null;
  return { label: t(LINK_KEYS[page.kind], { agency: t(AGENCY_KEYS[agency]) }), href: page.url };
}

/**
 * The button's words. A nitrox or specialty card names its kind ("Check Nitrox with SSI"), so a
 * diver's two cards at one agency do not wear the same button. It drops a member sign-in's
 * "(member sign-in)": with the extension, the staffer's own signed-in browser does the lookup, and
 * a signed-out one says so when it is pressed.
 */
export function agencyCheckButtonText(
  t: StaffTranslator,
  agency: CertificationAgency,
  kind?: AgencyListedKind,
): string {
  const name = t(AGENCY_KEYS[agency]);
  if (kind) {
    return t("divers.certifications.agencyCheck.checkCard", {
      card: t(KIND_KEYS[kind]),
      agency: name,
    });
  }
  const page = agencyVerificationPage(agency);
  return t(LINK_KEYS[page?.kind === "search_portal" ? "search_portal" : "check"], { agency: name });
}

/** What the agency was searched by, for "found this name, not this" and "found nobody". */
export function agencyCheckIdentity(
  agency: CertificationAgency,
): (typeof AGENCY_CHECKS)[CheckableAgency]["needs"] {
  return isCheckableAgency(agency) ? AGENCY_CHECKS[agency].needs : "birth_date";
}
