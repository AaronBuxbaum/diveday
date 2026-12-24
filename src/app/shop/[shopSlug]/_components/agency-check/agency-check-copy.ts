import { AGENCY_KEYS } from "@/app/shop/[shopSlug]/divers/[personId]/_components/shared";
import type { CertificationAgency } from "@/db/schema";
import {
  type AgencyVerificationPage,
  agencyVerificationPage,
} from "@/features/certifications/agency-verification";
import { fill } from "@/i18n/fill";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import {
  AGENCY_CHECKS,
  type AgencyListedKind,
  type CheckableAgency,
  isCheckableAgency,
} from "@/lib/certifications/agency-check";
import { mustExist } from "@/lib/platform/must-exist";
import { keysOf, recordFrom } from "@/lib/platform/typed-record";

/**
 * **The agency check's words, once** (H-20261008-cert-check-extension): the diver record's card, a
 * row on a departure's Trip page, a row on Today and a departure's "Check all" all say the same
 * thing about the same check, so they read it from here.
 */

/** Every word one card's check renders, translated with the agency's name in it. */
export type AgencyCheckCopy = {
  /** The button's words: "Check with SSI", "Check with PADI". */
  // copy-type-ok: there when the rule was set
  check: string;
  /**
   * The link's own words, back to the agency's page: the button's, except
   * that a member sign-in says so ("Check with PADI (member sign-in)").
   */
  // copy-type-ok: there when the rule was set
  link: string;
  /**
   * The button's words for a nitrox or specialty card, by kind: "Check Nitrox with SSI", so a
   * diver's two cards at one agency do not wear the same button.
   */
  checkKind: Record<AgencyListedKind, string>;
  // copy-type-ok: there when the rule was set
  checking: string;
  /** A pending card certified. */
  // copy-type-ok: there when the rule was set
  matched: string;
  /** An imported card confirmed. */
  // copy-type-ok: there when the rule was set
  matchedConfirmed: string;
  // copy-type-ok: there when the rule was set
  levelUnconfirmed: string;
  /** A nitrox or specialty card: the diver is on the page, this certification is not. */
  // copy-type-ok: there when the rule was set
  cardUnconfirmed: string;
  /** The diver's record is junior, limited or unfinished. */
  // copy-type-ok: there when the rule was set
  limitedCard: string;
  /** PADI shows a junior rating, and the diver is under 15. */
  // copy-type-ok: there when the rule was set
  juniorUnder15: string;
  /** Someone by this name, never with the birth date or card number typed. */
  // copy-type-ok: there when the rule was set
  namesake: string;
  // copy-type-ok: there when the rule was set
  noRecord: string;
  /** PADI listed more than one diver by this name. */
  // copy-type-ok: there when the rule was set
  severalRecords: string;
  /** The agency's page could not be read at all (the extension came back without it). */
  // copy-type-ok: there when the rule was set
  unreadable: string;
  /** The agency's page asks whether the staffer is human: open it and check there. */
  // copy-type-ok: there when the rule was set
  captcha: string;
  /** The agency's lookup page is not the shape the extension knows. */
  // copy-type-ok: there when the rule was set
  pageChanged: string;
  // copy-type-ok: there when the rule was set
  manualOpened: string;
  /** This copy of the extension does not check the agency: update it. */
  // copy-type-ok: there when the rule was set
  unsupported: string;
  /** A template: `{name}`. The page came back, but did not show this diver cleanly. */
  // copy-type-ok: there when the rule was set
  notFoundOnPage: string;
  /** DiveDay's own server did not answer: reload to see where the card stands. */
  // copy-type-ok: there when the rule was set
  noAnswer: string;
  /** "Sign in to the PADI Pros’ Site first": a lookup behind the shop's sign-in met a sign-in page. */
  // copy-type-ok: there when the rule was set
  signedOut: string;
  /** The link beside `signedOut`, to the page that signs the staffer in. */
  // copy-type-ok: there when the rule was set
  signIn: string;
  /** Chrome's site access keeps the extension off the agency's site: where to turn it on. */
  // copy-type-ok: there when the rule was set
  noAccess: string;
  /** Chrome updated or removed the extension under this open page: reload it. */
  // copy-type-ok: there when the rule was set
  extensionReloaded: string;
  /** "Add a birth date to check with NAUI": the record lacks what the lookup types, by what it lacks. */
  missing: Record<"birth_date" | "card_number", string>;
  /** "Try another spelling", and its two boxes and button (extension-certs-10). */
  // copy-type-ok: there when the rule was set
  anotherSpelling: string;
  // copy-type-ok: there when the rule was set
  givenName: string;
  // copy-type-ok: there when the rule was set
  familyName: string;
  // copy-type-ok: there when the rule was set
  checkAgain: string;
  /** Templates: `{when}`, and `{name}` for the staffer who ran it. A card's last check short of a match. */
  // copy-type-ok: there when the rule was set
  lastChecked: string;
  // copy-type-ok: there when the rule was set
  lastCheckedNoName: string;
  // copy-type-ok: there when the rule was set
  invalid: string;
  // copy-type-ok: there when the rule was set
  undo: string;
  // copy-type-ok: there when the rule was set
  undoPending: string;
  // copy-type-ok: there when the rule was set
  dismiss: string;
  // copy-type-ok: there when the rule was set
  undoFailed: string;
  /** "PADI also shows these certifications. Add them?": the page's other cards, after a match. */
  // copy-type-ok: there when the rule was set
  listedLead: string;
  /** A template: `{name}`. The same, where the diver's row may have left the page (Today). */
  // copy-type-ok: there when the rule was set
  listedLeadFor: string;
  // copy-type-ok: there when the rule was set
  listedAdd: string;
  // copy-type-ok: there when the rule was set
  listedAdding: string;
  /** The ticked cards were filed, pending a staffer's Mark certified. */
  // copy-type-ok: there when the rule was set
  listedAdded: string;
  // copy-type-ok: there when the rule was set
  listedFailed: string;
};

/** One agency's words, its name, and the page they fall back to. */
// copy-type-ok: there when the rule was set
export type AgencyCheckAgencyCopy = AgencyCheckCopy & { agency: string; href: string };

/** The words a departure's "Check all" adds around the per-card ones. */
export type AgencyCheckAllCopy = {
  /**
   * "Check all 9 cards with their agencies", by how many are left to check, counted on the server:
   * index N is the words for N cards.
   */
  start: readonly string[];
  /** The button that stops a running batch. */
  // copy-type-ok: there when the rule was set
  stop: string;
  /** A template: `{done}` of `{total}`, while it runs (`fill`). */
  // copy-type-ok: there when the rule was set
  progress: string;
  /** A template: `{checked}` and `{certified}`, once it ran to the end. */
  // copy-type-ok: there when the rule was set
  finished: string;
  /** A template: `{confirmed}`, added after `finished` or `cancelled` when imported cards were confirmed. */
  // copy-type-ok: there when the rule was set
  confirmed: string;
  /** A template: `{checked}` and `{certified}`, when the staffer stopped it. */
  // copy-type-ok: there when the rule was set
  cancelled: string;
  /** A template: `{name}` and `{agency}`, when two pages in a row could not be read. */
  // copy-type-ok: there when the rule was set
  stopped: string;
  /** A template: `{name}`, when DiveDay's own server did not answer. */
  // copy-type-ok: there when the rule was set
  stoppedTransport: string;
  /** A template: `{name}` and `{agency}`, when the staffer is not signed in to the agency. */
  // copy-type-ok: there when the rule was set
  stoppedSignedOut: string;
  /** A template: `{name}`, when Chrome updated or removed the extension under the page. */
  // copy-type-ok: there when the rule was set
  stoppedReloaded: string;
  /**
   * A template: `{agency}`, added once a run ends for each agency whose other
   * cards it left (a captcha, a changed page, an agency this copy does not check).
   */
  // copy-type-ok: there when the rule was set
  left: string;
};

/**
 * What a check is called beside a card, by what the agency's far side is: a portal with gaps is
 * "searched", and a member sign-in is named before the staffer meets the login form.
 */
const LINK_KEYS: Record<AgencyVerificationPage["kind"], StaffMessageKey> = {
  check: "divers.certifications.checkWithAgency",
  search_portal: "divers.certifications.searchAgencyPortal",
  member_sign_in: "divers.certifications.checkWithAgencyMemberSignIn",
};

/** The agency's link words ("Check with SSI"), or null for an agency with no page. */
export function agencyLinkLabel(
  t: StaffTranslator,
  agency: CertificationAgency,
): { label: string; href: string } | null {
  const page = agencyVerificationPage(agency);
  if (!page) return null;
  return { label: t(LINK_KEYS[page.kind], { agency: t(AGENCY_KEYS[agency]) }), href: page.url };
}

/**
 * One card's words, given the agency's link words. The button drops a member
 * sign-in's "(member sign-in)": with the extension, the staffer's own signed-in
 * browser does the lookup, and a signed-out one says so when it is pressed.
 */
function agencyCheckCopy(
  t: StaffTranslator,
  agency: CertificationAgency,
  link: string,
): AgencyCheckCopy {
  const name = t(AGENCY_KEYS[agency]);
  const signIn = agencyVerificationPage(agency)?.kind === "member_sign_in";
  // What the agency was searched by, for "found this name, not this" and "found nobody".
  const identity = isCheckableAgency(agency) ? AGENCY_CHECKS[agency].needs : "birth_date";
  const kindNames: Record<AgencyListedKind, string> = {
    nitrox: t("shared.certificationSummary.nitrox"),
    deep: t("shared.readiness.specialties.deep"),
    wreck: t("shared.readiness.specialties.wreck"),
    night: t("shared.readiness.specialties.night"),
    drysuit: t("shared.readiness.specialties.drysuit"),
    cavern: t("shared.readiness.specialties.cavern"),
  };
  const checkKind = recordFrom(keysOf(kindNames), (kind) =>
    t("divers.certifications.agencyCheck.checkCard", {
      card: kindNames[kind],
      agency: name,
    }),
  );
  return {
    check: signIn ? t("divers.certifications.checkWithAgency", { agency: name }) : link,
    checkKind,
    link,
    checking: t("divers.certifications.agencyCheck.checking", { agency: name }),
    manualOpened: t("divers.certifications.agencyCheck.manualOpened"),
    matched: t("divers.certifications.agencyCheck.matched", { agency: name }),
    matchedConfirmed: t("divers.certifications.agencyCheck.matchedConfirmed", { agency: name }),
    levelUnconfirmed: t("divers.certifications.agencyCheck.levelUnconfirmed", { agency: name }),
    cardUnconfirmed: t("divers.certifications.agencyCheck.cardUnconfirmed", { agency: name }),
    limitedCard: t("divers.certifications.agencyCheck.limitedCard", { agency: name }),
    juniorUnder15: t("divers.certifications.agencyCheck.juniorUnder15", { agency: name }),
    namesake: t("divers.certifications.agencyCheck.namesake", { agency: name, identity }),
    // The CMAS portal is filled in federation by federation: a gap there is
    // not a sign the card is wrong.
    noRecord:
      agency === "cmas"
        ? t("divers.certifications.agencyCheck.noRecordCmas")
        : t("divers.certifications.agencyCheck.noRecord", { agency: name, identity }),
    severalRecords: t("divers.certifications.agencyCheck.severalRecords", { agency: name }),
    unreadable: t("divers.certifications.agencyCheck.unreadable", { agency: name }),
    captcha: t("divers.certifications.agencyCheck.captcha", { agency: name }),
    pageChanged: t("divers.certifications.agencyCheck.pageChanged", { agency: name }),
    unsupported: t("divers.certifications.agencyCheck.unsupported", { agency: name }),
    // The agency now, the diver in the browser: one host holds many divers.
    notFoundOnPage: fill(t.raw("divers.certifications.agencyCheck.notFoundOnPage"), {
      agency: name,
    }),
    noAnswer: t("divers.certifications.agencyCheck.noAnswer"),
    signedOut: t("divers.certifications.agencyCheck.signedOut", { agency: name }),
    signIn: t("divers.certifications.agencyCheck.signIn"),
    noAccess: t("divers.certifications.agencyCheck.noAccess", { agency: name }),
    extensionReloaded: t("divers.certifications.agencyCheck.extensionReloaded"),
    missing: {
      birth_date: t("divers.certifications.agencyCheck.missing", {
        agency: name,
        identity: "birth_date",
      }),
      card_number: t("divers.certifications.agencyCheck.missing", {
        agency: name,
        identity: "card_number",
      }),
    },
    anotherSpelling: t("divers.certifications.agencyCheck.anotherSpelling"),
    givenName: t("divers.certifications.agencyCheck.givenName"),
    familyName: t("divers.certifications.agencyCheck.familyName"),
    checkAgain: t("divers.certifications.agencyCheck.checkAgain"),
    lastChecked: fill(t.raw("divers.certifications.agencyCheck.lastChecked"), { agency: name }),
    lastCheckedNoName: fill(t.raw("divers.certifications.agencyCheck.lastCheckedNoName"), {
      agency: name,
    }),
    invalid: t("divers.notices.invalid"),
    undo: t("shared.undoToast.undo"),
    undoPending: t("words.busy.undoing"),
    dismiss: t("shared.undoToast.dismiss"),
    undoFailed: t("divers.notices.cardUndoFailed"),
    listedLead: t("divers.certifications.agencyCheck.listed.lead", { agency: name }),
    listedLeadFor: fill(t.raw("divers.certifications.agencyCheck.listed.leadFor"), {
      agency: name,
    }),
    listedAdd: t("divers.certifications.agencyCheck.listed.add"),
    listedAdding: t("words.busy.adding"),
    listedAdded: t("divers.certifications.agencyCheck.listed.added"),
    listedFailed: t("divers.certifications.agencyCheck.listed.failed"),
  };
}

/** One agency's words with its name and page, or null for an agency with no page. */
export function agencyCheckAgencyCopy(
  t: StaffTranslator,
  agency: CertificationAgency,
): AgencyCheckAgencyCopy | null {
  const link = agencyLinkLabel(t, agency);
  if (!link) return null;
  return {
    ...agencyCheckCopy(t, agency, link.label),
    agency: t(AGENCY_KEYS[agency]),
    href: link.href,
  };
}

/** Every agency the extension checks, with its words: what a page of many divers' cards hands down. */
export function agencyCheckCopies(
  t: StaffTranslator,
): Record<CheckableAgency, AgencyCheckAgencyCopy> {
  return recordFrom(keysOf(AGENCY_CHECKS), (agency) =>
    mustExist(agencyCheckAgencyCopy(t, agency), `the ${agency} check page`),
  );
}

/** The departure's "Check all" words: the counts now, the running numbers in the browser. */
export function agencyCheckAllCopy(
  t: StaffTranslator,
  count: number,
  /** Today's run covers the next few days' departures, and says so. */
  scope: "departure" | "days" = "departure",
): AgencyCheckAllCopy {
  const start =
    scope === "days"
      ? "trips.roster.agencyCheckAll.startDays"
      : "trips.roster.agencyCheckAll.start";
  return {
    start: Array.from({ length: count + 1 }, (_, each) => t(start, { count: each })),
    stop: t("trips.roster.agencyCheckAll.stop"),
    progress: t.raw("trips.roster.agencyCheckAll.progress"),
    finished: t.raw("trips.roster.agencyCheckAll.finished"),
    confirmed: t.raw("trips.roster.agencyCheckAll.confirmed"),
    cancelled: t.raw("trips.roster.agencyCheckAll.cancelled"),
    stopped: t.raw("trips.roster.agencyCheckAll.stopped"),
    stoppedTransport: t.raw("trips.roster.agencyCheckAll.stoppedTransport"),
    stoppedSignedOut: t.raw("trips.roster.agencyCheckAll.stoppedSignedOut"),
    stoppedReloaded: t.raw("trips.roster.agencyCheckAll.stoppedReloaded"),
    left: t.raw("trips.roster.agencyCheckAll.left"),
  };
}
