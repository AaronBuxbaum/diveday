import type { AgencyCheckResult } from "@/app/shop/[shopSlug]/divers/[personId]/agency-check-actions";
import type { CertificationAgency } from "@/db/schema";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import type { AgencyCheckLast } from "@/lib/certifications/agency-check";
import type { AgencyCheckOutcome } from "@/lib/certifications/agency-check-queue";
import {
  type ExtensionFailureReason,
  extensionVersion,
} from "@/lib/certifications/cert-check-extension";
import { agencyCheckIdentity } from "./agency-check-words";

/**
 * Why a check came back with no verdict, or null when it has one:
 * - `page`: the extension did not answer, or could not fill the agency's
 *   form. The staffer is told the agency's page could not be read.
 * - `captcha`: the agency's page asks whether the staffer is human. They are
 *   told to open it and check there.
 * - `page_changed`: the agency's lookup page has no box or button where the
 *   lookup expects one. They are told it changed, and to check on its page.
 *   (Its shape goes to DiveDay's log, but a report may never arrive, so the
 *   sentence never says it did.)
 * - `unsupported`: this copy of the extension does not check the agency.
 *   They are told to update it, and to check on the agency's page.
 * - `signed_out`: a lookup behind the shop's own sign-in (PADI) met a sign-in
 *   page. The staffer is told to sign in first.
 * - `transport`: DiveDay's own server did not answer. The card may or may not
 *   have been written, so the staffer is told to reload and see.
 * - `no_access`: Chrome keeps the extension off the agency's site. The
 *   staffer is told where to turn it on.
 * - `extension_reloaded`: Chrome updated or removed the extension while this
 *   page stayed open. The staffer is told to reload the page.
 *
 * For all but the last nothing was judged and nothing was written; all but
 * `signed_out` and `transport` send the page's shape to DiveDay's log
 * (`reportFailedCheck`).
 */
export type AgencyCheckFailure =
  | "page"
  | "captcha"
  | "page_changed"
  | "manual_opened"
  | "unsupported"
  | "signed_out"
  | "transport"
  | "no_access"
  | "extension_reloaded"
  | null;

/** The extension's failure reason, as this check reads it. */
export function agencyCheckFailure(reason: ExtensionFailureReason): AgencyCheckFailure {
  if (
    reason === "signed_out" ||
    reason === "captcha" ||
    reason === "page_changed" ||
    reason === "manual_opened" ||
    reason === "unsupported" ||
    reason === "no_access" ||
    reason === "extension_reloaded"
  ) {
    return reason;
  }
  return "page";
}

/** Where PADI's Pros' Site signs a staffer in: the link beside "Sign in to the PADI Pros' Site first". */
export const PADI_SIGN_IN_URL = "https://pro.padi.com/";

/**
 * The link under a check's sentence, whatever it came to (extension-certs-08): the agency's own
 * page, or, when the staffer must sign in first, the page that signs them in.
 */
export function agencyCheckLink(
  failure: AgencyCheckFailure,
  agencyLink: { href: string; label: string },
  t: StaffTranslator,
): { href: string; label: string } {
  return failure === "signed_out"
    ? { href: PADI_SIGN_IN_URL, label: t("divers.certifications.agencyCheck.signIn") }
    : agencyLink;
}

/**
 * Whether the staffer's next step is the agency's own page: it answered short of a match, or asked
 * whether they are human, or has changed, or this copy of the extension does not check it.
 */
export function agencyCheckSendsToAgency(
  result: AgencyCheckResult,
  failure: AgencyCheckFailure,
): boolean {
  return (
    failure === "captcha" ||
    failure === "page_changed" ||
    failure === "manual_opened" ||
    failure === "unsupported" ||
    agencyCheckAnswered(result)
  );
}

/**
 * **What one card's check came to**, read the same way wherever it was
 * pressed (H-20261008-cert-check-extension).
 */
export function agencyCheckOutcome(
  result: AgencyCheckResult,
  failure: AgencyCheckFailure,
): AgencyCheckOutcome | null {
  // A captcha, a changed page or an unchecked agency leaves that agency's
  // other cards in a "Check all"; an unreadable page counts toward two in a row.
  if (failure === "page") return "unreadable";
  if (failure) return failure;
  if (!result) return null;
  if (!result.ok) return "refused";
  if (result.verdict === "undone") return null;
  if (result.verdict === "match") return result.effect;
  return result.verdict;
}

/** What a match says: a pending card certified, or an imported one confirmed. */
export function agencyCheckMatchedText(
  result: Extract<AgencyCheckResult, { verdict: "match" }>,
  t: StaffTranslator,
  agency: CertificationAgency,
): string {
  return t(
    result.effect === "confirmed"
      ? "divers.certifications.agencyCheck.matchedConfirmed"
      : "divers.certifications.agencyCheck.matched",
    { agency: t(AGENCY_KEYS[agency]) },
  );
}

function verdictText(
  t: StaffTranslator,
  agency: CertificationAgency,
  verdict: Extract<AgencyCheckResult, { ok: true }>["verdict"],
  listedCard: boolean | undefined,
  name: string,
): string | null {
  const values = { agency: t(AGENCY_KEYS[agency]) };
  const identity = agencyCheckIdentity(agency);
  switch (verdict) {
    case "level_unconfirmed":
      return t(
        listedCard
          ? "divers.certifications.agencyCheck.cardUnconfirmed"
          : "divers.certifications.agencyCheck.levelUnconfirmed",
        values,
      );
    case "limited_card":
      return t("divers.certifications.agencyCheck.limitedCard", values);
    case "junior_under_15":
      return t("divers.certifications.agencyCheck.juniorUnder15", values);
    case "namesake":
      return t("divers.certifications.agencyCheck.namesake", { ...values, identity });
    case "no_record":
      // CMAS federations fill the portal one by one: a gap is no sign the card is wrong.
      return agency === "cmas"
        ? t("divers.certifications.agencyCheck.noRecordCmas")
        : t("divers.certifications.agencyCheck.noRecord", { ...values, identity });
    case "several_records":
      return t("divers.certifications.agencyCheck.severalRecords", values);
    case "unreadable":
      return t("divers.certifications.agencyCheck.notFoundOnPage", { ...values, name });
    case "match":
    case "undone":
      return null;
  }
}

const FAILURE_KEYS = {
  page: "divers.certifications.agencyCheck.unreadable",
  signed_out: "divers.certifications.agencyCheck.signedOut",
  captcha: "divers.certifications.agencyCheck.captcha",
  page_changed: "divers.certifications.agencyCheck.pageChanged",
  manual_opened: "divers.certifications.agencyCheck.manualOpened",
  unsupported: "divers.certifications.agencyCheck.unsupported",
  transport: "divers.certifications.agencyCheck.noAnswer",
  no_access: "divers.certifications.agencyCheck.noAccess",
  extension_reloaded: "divers.certifications.agencyCheck.extensionReloaded",
} as const satisfies Record<NonNullable<AgencyCheckFailure>, StaffMessageKey>;

/** The sentence beside the card, or null when the card says it (a match certifies it, an Undo not). */
export function agencyCheckOutcomeText(
  t: StaffTranslator,
  agency: CertificationAgency,
  result: AgencyCheckResult,
  failure: AgencyCheckFailure,
  name: string,
): string | null {
  if (failure) return t(FAILURE_KEYS[failure], { agency: t(AGENCY_KEYS[agency]) });
  if (!result) return null;
  if (!result.ok) {
    return t(
      result.reason === "not-undoable" ? "divers.notices.cardUndoFailed" : "divers.notices.invalid",
    );
  }
  return verdictText(t, agency, result.verdict, "listedCard" in result && result.listedCard, name);
}

/**
 * The agency's own words about this diver, shown under a result short of a
 * match: only ever this diver's record, never a namesake's.
 */
export function agencyCheckEvidence(result: AgencyCheckResult): string | null {
  return result?.ok === true && "evidence" in result ? result.evidence : null;
}

/**
 * Whether the agency's page answered, short of a match: the staffer's next
 * step is reading the agency's own page, so its link takes the button's place.
 */
export function agencyCheckAnswered(result: AgencyCheckResult): boolean {
  return result?.ok === true && result.verdict !== "match" && result.verdict !== "undone";
}

/**
 * What the action is posted for one card: the card and the page's text, nothing the browser
 * decided.
 */
export function agencyCheckForm(
  certificationId: string,
  pageText: string,
  options: {
    refreshLater?: boolean;
    cardType?: "nitrox" | "specialty";
    /** The names the lookup typed, when not the record's first and last word (extension-certs-10). */
    names?: { firstName: string; lastName: string };
  } = {},
): FormData {
  const formData = new FormData();
  formData.set("certificationId", certificationId);
  // Which table the card is in; absent for a level card.
  if (options.cardType) formData.set("cardType", options.cardType);
  formData.set("pageText", pageText);
  if (options.refreshLater) formData.set("refresh", "later");
  if (options.names) {
    formData.set("firstName", options.names.firstName);
    formData.set("lastName", options.names.lastName);
  }
  // Which copy of the extension read the page, for the verdict's log line.
  const version = extensionVersion();
  if (version) formData.set("version", version);
  return formData;
}

/**
 * Whether a verdict leaves room for another spelling of the diver's name: the agency found nobody
 * by it, someone by it with other details, or a page without them on it (extension-certs-10).
 */
export function agencyCheckMissedName(result: AgencyCheckResult): boolean {
  return (
    result?.ok === true &&
    (result.verdict === "no_record" ||
      result.verdict === "namesake" ||
      result.verdict === "unreadable")
  );
}

/**
 * **A card's last check, short of a match** (extension-certs-12): who ran it and when, then what it
 * came to, in the words the check said at the time.
 */
export function agencyCheckLastText(
  t: StaffTranslator,
  agency: CertificationAgency,
  last: AgencyCheckLast,
  when: string,
  name: string,
): string {
  const values = { agency: t(AGENCY_KEYS[agency]), when };
  const who = last.byName
    ? t("divers.certifications.agencyCheck.lastChecked", { ...values, name: last.byName })
    : t("divers.certifications.agencyCheck.lastCheckedNoName", values);
  // The page's words are never kept, so a verdict that showed them says its sentence alone.
  const said = verdictText(t, agency, last.verdict, false, name);
  return said ? `${who} ${said}` : who;
}
