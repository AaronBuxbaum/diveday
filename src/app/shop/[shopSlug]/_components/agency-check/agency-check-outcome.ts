import type { AgencyCheckResult } from "@/app/shop/[shopSlug]/divers/[personId]/agency-check-actions";
import { fill } from "@/i18n/fill";
import type { AgencyCheckLast } from "@/lib/certifications/agency-check";
import type { AgencyCheckOutcome } from "@/lib/certifications/agency-check-queue";
import {
  type ExtensionFailureReason,
  extensionVersion,
} from "@/lib/certifications/cert-check-extension";
import type { AgencyCheckCopy } from "./agency-check-copy";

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
 * The link under a check's sentence, whatever it came to (extension-certs-08):
 * the agency's own page, or, when the staffer must sign in first, the page
 * that signs them in.
 */
export function agencyCheckLink(
  failure: AgencyCheckFailure,
  agencyLink: { href: string; label: string },
  copy: Pick<AgencyCheckCopy, "signIn">,
): { href: string; label: string } {
  return failure === "signed_out" ? { href: PADI_SIGN_IN_URL, label: copy.signIn } : agencyLink;
}

/**
 * Whether the staffer's next step is the agency's own page: it answered short
 * of a match, or asked whether they are human, or has changed, or this copy
 * of the extension does not check it. Its link takes the button's place.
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
  copy: Pick<AgencyCheckCopy, "matched" | "matchedConfirmed">,
): string {
  return result.effect === "confirmed" ? copy.matchedConfirmed : copy.matched;
}

/**
 * The sentence beside the card, or null when the card says it itself (a match
 * certifies it; an Undo puts it back). Anything short of a match is a warning
 * the staffer reads, with the link back to the agency's own page beside it.
 * `name` is the diver as the lookup typed them: a page that came back without
 * them is said as that diver's, not as the page's.
 */
export function agencyCheckOutcomeText(
  result: AgencyCheckResult,
  failure: AgencyCheckFailure,
  copy: AgencyCheckCopy,
  name: string,
): string | null {
  if (failure === "signed_out") return copy.signedOut;
  if (failure === "captcha") return copy.captcha;
  if (failure === "page_changed") return copy.pageChanged;
  if (failure === "manual_opened") return copy.manualOpened;
  if (failure === "unsupported") return copy.unsupported;
  if (failure === "transport") return copy.noAnswer;
  if (failure === "no_access") return copy.noAccess;
  if (failure === "extension_reloaded") return copy.extensionReloaded;
  if (failure) return copy.unreadable;
  if (!result) return null;
  if (!result.ok) return result.reason === "not-undoable" ? copy.undoFailed : copy.invalid;
  switch (result.verdict) {
    case "level_unconfirmed":
      return result.listedCard ? copy.cardUnconfirmed : copy.levelUnconfirmed;
    case "limited_card":
      return copy.limitedCard;
    case "junior_under_15":
      return copy.juniorUnder15;
    case "namesake":
      return copy.namesake;
    case "no_record":
      return copy.noRecord;
    case "several_records":
      return copy.severalRecords;
    case "unreadable":
      return fill(copy.notFoundOnPage, { name });
    default:
      return null;
  }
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
 * What the action is posted for one card: the card and the page's text,
 * nothing the browser decided. A "Check all" card adds `refresh=later`, so the
 * page repaints once when the run ends rather than after every card.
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
  // Which table the card is in; absent for a level card (issue #2592).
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
 * Whether a verdict leaves room for another spelling of the diver's name: the
 * agency found nobody by it, someone by it with other details, or a page
 * without them on it (extension-certs-10).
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
 * **A card's last check, short of a match** (extension-certs-12): who ran it
 * and when, then what it came to, in the words the check said at the time.
 * `when` is the time already written in the shop's zone; `name` the diver.
 */
export function agencyCheckLastText(
  last: AgencyCheckLast,
  when: string,
  copy: AgencyCheckCopy,
  name: string,
): string {
  const who = last.byName
    ? fill(copy.lastChecked, { when, name: last.byName })
    : fill(copy.lastCheckedNoName, { when });
  // The page's words are never kept, so a verdict that showed them says its sentence alone.
  const result = { ok: true, verdict: last.verdict, evidence: "" } as AgencyCheckResult;
  const said = agencyCheckOutcomeText(result, null, copy, name);
  return said ? `${who} ${said}` : who;
}
