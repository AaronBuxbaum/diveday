/** One line per judged check in DiveDay's log: agency, verdict code, extension version, shop. */
export const AGENCY_CHECK_VERDICT_LOG_EVENT = "agency_check.verdict";

/** A verdict short of a match, as a card keeps it (`cards.agency_check_verdict`). */
export type AgencyCheckKeptVerdict = Exclude<AgencyCheckVerdict["verdict"], "match">;

/**
 * **The last check a card keeps**, short of a match (extension-certs-12):
 * the verdict code, when (ISO), and who ran it. Shown beside the card, and a
 * "Check all" passes over a card checked within {@link AGENCY_CHECK_RECENT_MS}.
 */
export type AgencyCheckLast = {
  verdict: AgencyCheckKeptVerdict;
  at: string;
  byName: string | null;
};

/** A card's kept verdict as a page shows it, from its three columns and the checker's name; null when it has none. */
export function agencyCheckLast(row: {
  agencyCheckVerdict: AgencyCheckKeptVerdict | null;
  agencyCheckVerdictAt: Date | null;
  agencyCheckVerdictByName: string | null;
}): AgencyCheckLast | null {
  if (!row.agencyCheckVerdict || !row.agencyCheckVerdictAt) return null;
  return {
    verdict: row.agencyCheckVerdict,
    at: row.agencyCheckVerdictAt.toISOString(),
    byName: row.agencyCheckVerdictByName,
  };
}

/** How long a kept verdict keeps a card out of a "Check all": a day. */
export const AGENCY_CHECK_RECENT_MS = 24 * 60 * 60 * 1000;

/** Whether a card's kept verdict is recent enough that a "Check all" passes over it. */
export function checkedRecently(last: AgencyCheckLast | null | undefined, nowMs: number): boolean {
  if (!last) return false;
  const at = Date.parse(last.at);
  return Number.isFinite(at) && nowMs - at < AGENCY_CHECK_RECENT_MS;
}

export type AgencyCheckVerdict =
  /** The diver, at this level: certify the card. */
  | { verdict: "match"; evidence: string }
  /** The diver is there, this level is not (or not cleanly): a staffer looks. */
  | { verdict: "level_unconfirmed"; evidence: string }
  /** The diver is there, on a junior, limited or unfinished rating: a staffer looks. */
  | { verdict: "limited_card"; evidence: string }
  /** PADI shows a Junior rating and the diver is under 15: recorded by hand. */
  | { verdict: "junior_under_15"; evidence: string }
  /**
   * The page names someone by this name, never with the birth date or card
   * number typed. Another person: none of their words come back.
   */
  | { verdict: "namesake" }
  /** The agency says it found nobody. The card stays as it was. */
  | { verdict: "no_record" }
  /** The page lists several divers by this name (PADI): a staffer reads it. */
  | { verdict: "several_records" }
  /** The page did not read as a result either way. The card stays as it was. */
  | { verdict: "unreadable" };
