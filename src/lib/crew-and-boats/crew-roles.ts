import {
  type CalendarDate,
  calendarDateInTimezone,
  isCalendarDateExpired,
  isValidCalendarDate,
} from "@/lib/time/calendar-date";

/**
 * Who counts as what on one trip's crew: shop-wide roles (`person_roles`) say what a person is
 * qualified for; `trip_assignments.trip_role` says what they do on this sailing. The supervision ratio
 * is a safety number, so every counting site routes through {@link countInWaterCrew}.
 */

/** The jobs rostered on one trip, a subset of `person_role`; the `trip_assignment_role` enum is built from it. */
export const TRIP_CREW_ROLES = ["instructor", "divemaster", "captain", "crew"] as const;

export type TripCrewRole = (typeof TRIP_CREW_ROLES)[number];

/** What a crew member adds to the ratio; `certified_assistant` is a Divemaster or Assistant Instructor (`assistantBonusPerInstructor`). */
export type InWaterCrewRole = "instructor" | "certified_assistant" | "none";

/** The two rungs a lapsed rating can take someone off ({@link lapsedRungs}). */
export type LapsedRung = Exclude<InWaterCrewRole, "none">;

export type TripCrewAssignment = {
  /** The job on this trip, or null/undefined: unspecified counts by shop-wide inference, not a safety claim. */
  tripRole?: TripCrewRole | null;
  /** The standing roles this person holds in the shop (`person_roles`). */
  shopRoles: readonly string[];
  /**
   * Rungs lapsed on the counted day ({@link lapsedRungs}), or undefined for "not read". The supervision
   * claim reads them; money and roster paths never do (H-20260825-staff-credentials-renewal-clock).
   */
  lapsedRungs?: readonly LapsedRung[];
  /** Recorded ratings exist but none are issued by the first dive day. */
  unverifiedRungs?: readonly LapsedRung[];
};

/** One recorded staff credential, as much as currency needs. */
export type RatingCredential = { kind: string; issuedAt?: string | null; renewsAt: string | null };

/** An unknown issue date retains the existing unknown-date behavior. */
export function credentialIssuedBy(
  issuedAt: string | null | undefined,
  day: CalendarDate,
): boolean {
  return !issuedAt || !isValidCalendarDate(issuedAt) || issuedAt <= day;
}

/** Kinds that must carry a renewal date: an undated pro card would read as current forever. */
export const RENEWAL_DATE_REQUIRED_KINDS: readonly string[] = [
  "instructor_rating",
  "divemaster_rating",
];

/** Credential kinds evidencing each rung; a lapsed pro is out of status at every rung with that agency. */
const RUNG_EVIDENCE: Record<LapsedRung, readonly string[]> = {
  instructor: ["instructor_rating"],
  certified_assistant: ["instructor_rating", "assistant_instructor_rating", "divemaster_rating"],
};

/** Kinds {@link lapsedRungs} reads, so the staffing week's expired line skips them. */
export const RUNG_EVIDENCE_KINDS: readonly string[] = [
  ...new Set(Object.values(RUNG_EVIDENCE).flat()),
];

/** The roles a credential can answer; shop and per-trip roles share these names. */
export type CredentialedRole = "instructor" | "assistant_instructor" | "divemaster" | "captain";

/**
 * The kinds answering each role, in rung order: higher answers lower; only a captain's licence answers
 * captain; free-text `other` answers none. Words only, never a gate (H-20260825-staff-credentials-renewal-clock).
 */
const ROLE_CREDENTIAL_KINDS: Record<CredentialedRole, readonly string[]> = {
  instructor: ["instructor_rating"],
  assistant_instructor: ["instructor_rating", "assistant_instructor_rating"],
  divemaster: ["instructor_rating", "assistant_instructor_rating", "divemaster_rating"],
  captain: ["captains_licence"],
};

export function isCredentialedRole(role: string): role is CredentialedRole {
  return Object.hasOwn(ROLE_CREDENTIAL_KINDS, role);
}

/** The credentialed roles a person has no matching credential for; roles no credential can answer are never reported. */
export function rolesMissingCredential(
  roles: readonly string[],
  credentialKinds: readonly string[],
): CredentialedRole[] {
  return roles
    .filter(isCredentialedRole)
    .filter((role) => !ROLE_CREDENTIAL_KINDS[role].some((kind) => credentialKinds.includes(kind)));
}

/**
 * Which rungs have lapsed on `divesOn`: only when at least one rating evidences the rung and every one
 * renewed before it. Nothing recorded, an undated or invalid date, or one current rating is not a lapse;
 * a date is good through its own day (`isCalendarDateExpired`). `divesOn` is the departure's last day
 * ({@link lastDayOfDeparture}). Review status is not read.
 */
export function lapsedRungs(
  credentials: readonly RatingCredential[],
  divesOn: CalendarDate,
  firstDay: CalendarDate = divesOn,
): LapsedRung[] {
  const lapsed: LapsedRung[] = [];
  for (const rung of ["instructor", "certified_assistant"] as const) {
    const evidence = credentials.filter(
      (credential) =>
        RUNG_EVIDENCE[rung].includes(credential.kind) &&
        credentialIssuedBy(credential.issuedAt, firstDay),
    );
    const allLapsed =
      evidence.length > 0 &&
      evidence.every(
        ({ renewsAt }) =>
          renewsAt !== null &&
          isValidCalendarDate(renewsAt) &&
          isCalendarDateExpired(renewsAt, divesOn),
      );
    if (allLapsed) lapsed.push(rung);
  }
  return lapsed;
}

/** Rungs with recorded evidence, but no rating issued by the first dive day. */
export function unverifiedRungs(
  credentials: readonly RatingCredential[],
  firstDay: CalendarDate,
): LapsedRung[] {
  return (["instructor", "certified_assistant"] as const).filter((rung) => {
    const evidence = credentials.filter((card) => RUNG_EVIDENCE[rung].includes(card.kind));
    return (
      evidence.length > 0 && evidence.every((card) => !credentialIssuedBy(card.issuedAt, firstDay))
    );
  });
}

/** The shop-local day a departure is last in the water; a millisecond off the end keeps a midnight end on its day. */
export function lastDayOfDeparture(endsAt: Date, timeZone: string): CalendarDate {
  return calendarDateInTimezone(new Date(endsAt.getTime() - 1), timeZone);
}

/**
 * The single rule: (1) an unspecified per-trip role falls through to shop-wide inference; (2) a per-trip
 * role only ever narrows, never raises, so the roster can never mint a credential.
 */
export function inWaterCrewRole(member: TripCrewAssignment): InWaterCrewRole {
  // A fully lapsed rung is not held, so property 2 covers it.
  const lapsed = [...(member.lapsedRungs ?? []), ...(member.unverifiedRungs ?? [])];
  const holdsInstructor = member.shopRoles.includes("instructor") && !lapsed.includes("instructor");
  /**
   * The rungs worth an assistant, not an instructor: under PADI an Assistant Instructor is an assistant for
   * the open-water dive of a session (the DSD cap grants an assistant nothing). `instructor` is listed for the
   * lapse alone, so a current Divemaster card counts when the instructor rating lapsed.
   */
  const holdsCertifiedAssistant =
    (member.shopRoles.includes("divemaster") ||
      member.shopRoles.includes("assistant_instructor") ||
      member.shopRoles.includes("instructor")) &&
    !lapsed.includes("certified_assistant");
  // No per-trip role: exactly the shop-wide inference, unchanged.
  if (!member.tripRole) {
    if (holdsInstructor) return "instructor";
    return holdsCertifiedAssistant ? "certified_assistant" : "none";
  }
  // Rostered off the ratio: captain and deckhand supervise nobody in the water.
  if (member.tripRole === "captain" || member.tripRole === "crew") return "none";
  if (member.tripRole === "instructor") {
    if (holdsInstructor) return "instructor";
    // Rostered instructor without the qualification: counts for what they hold (property 2).
    return holdsCertifiedAssistant ? "certified_assistant" : "none";
  }
  // `divemaster`: an assistant, and an instructor working as one is one.
  return holdsInstructor || holdsCertifiedAssistant ? "certified_assistant" : "none";
}

/** Fold one trip's join rows into one entry per person, so two roles never double-count. */
export function groupCrewAssignments(
  rows: Iterable<{ personId: string; tripRole: TripCrewRole | null; role: string | null }>,
): (TripCrewAssignment & { personId: string; shopRoles: string[] })[] {
  const byPerson = new Map<
    string,
    TripCrewAssignment & { personId: string; shopRoles: string[] }
  >();
  for (const row of rows) {
    const entry = byPerson.get(row.personId) ?? {
      personId: row.personId,
      tripRole: row.tripRole,
      shopRoles: [],
    };
    if (row.role && !entry.shopRoles.includes(row.role)) entry.shopRoles.push(row.role);
    byPerson.set(row.personId, entry);
  }
  return [...byPerson.values()];
}

export type InWaterCrewCount = {
  instructorCount: number;
  /** Divemasters and Assistant Instructors in the water; each buys `assistantBonusPerInstructor` students. */
  assistantCount: number;
};

/** Count a trip's crew for the ratio gates; one entry per person, never per join row. */
export function countInWaterCrew(members: Iterable<TripCrewAssignment>): InWaterCrewCount {
  let instructorCount = 0;
  let assistantCount = 0;
  for (const member of members) {
    const rung = inWaterCrewRole(member);
    if (rung === "instructor") instructorCount += 1;
    else if (rung === "certified_assistant") assistantCount += 1;
  }
  return { instructorCount, assistantCount };
}

/** Whether a recorded lapse took this person down a rung, so surfaces explain the gap. */
export function narrowedByLapse(member: TripCrewAssignment): boolean {
  return rungLostToLapse(member) !== null;
}

/** The rung a lapse took this person off, or null; only a lost instructor rung explains "no instructor". */
export function rungLostToLapse(member: TripCrewAssignment): LapsedRung | null {
  if (!member.lapsedRungs || member.lapsedRungs.length === 0) return null;
  const lapseOnly = { ...member, unverifiedRungs: undefined };
  const roster = inWaterCrewRole({ ...lapseOnly, lapsedRungs: undefined });
  if (roster === "none" || inWaterCrewRole(lapseOnly) === roster) return null;
  return roster;
}

/** The rung lost specifically because no rating was issued by the first dive day. */
export function rungLostToUnverified(member: TripCrewAssignment): LapsedRung | null {
  if (!member.unverifiedRungs?.length) return null;
  const withoutUnverified = inWaterCrewRole({ ...member, unverifiedRungs: undefined });
  if (withoutUnverified === "none" || inWaterCrewRole(member) === withoutUnverified) return null;
  return withoutUnverified;
}

/** The count with and without credentials read; a gap is a lapse's only when the two disagree on it. */
export function countBothClaims(members: readonly TripCrewAssignment[]): {
  supervision: InWaterCrewCount;
  roster: InWaterCrewCount;
} {
  return {
    supervision: countInWaterCrew(members),
    roster: countInWaterCrew(
      members.map((member) => ({ ...member, lapsedRungs: undefined, unverifiedRungs: undefined })),
    ),
  };
}

/** What to show beside a crew name on a trip surface: the rostered job, else standing roles. */
export function effectiveCrewRoles(member: TripCrewAssignment): string[] {
  return member.tripRole ? [member.tripRole] : [...member.shopRoles];
}

/** The standing roles that put a person in the water when no job is rostered. */
const IN_WATER_SHOP_ROLES = ["instructor", "assistant_instructor", "divemaster"] as const;

/**
 * Whether this crew member gets wet on this trip (a tank on the packing list): the rostered job, else
 * standing roles. Not the ratio: an unqualified person rostered in the water still needs a tank.
 */
export function divesOnTrip(member: TripCrewAssignment): boolean {
  if (member.tripRole) {
    return member.tripRole === "instructor" || member.tripRole === "divemaster";
  }
  return IN_WATER_SHOP_ROLES.some((role) => member.shopRoles.includes(role));
}

/** Standing roles that are a professional rating, most senior first. */
const PROFESSIONAL_RATINGS = [
  "instructor",
  "assistant_instructor",
  "divemaster",
  "captain",
] as const;

/**
 * The rating beside the job, for the departure log and incident export: only what the job does not
 * already say, never an empty bracket. Never added to `trip_assignment_role` (glossary "Per-trip crew role").
 */
export function standingRatingsBesideJob(member: TripCrewAssignment): string[] {
  if (!member.tripRole) return [];
  const job = member.tripRole;
  return PROFESSIONAL_RATINGS.filter(
    (rating) => rating !== job && member.shopRoles.includes(rating),
  );
}

const RATINGS_THAT_DO: Record<(typeof PROFESSIONAL_RATINGS)[number], readonly string[]> = {
  instructor: ["instructor"],
  assistant_instructor: ["instructor", "assistant_instructor"],
  divemaster: ["instructor", "assistant_instructor", "divemaster"],
  captain: ["captain"],
};

export function canTakePlaceOf(leaving: TripCrewAssignment, joiningRoles: readonly string[]) {
  return PROFESSIONAL_RATINGS.filter((rating) =>
    leaving.tripRole ? leaving.tripRole === rating : leaving.shopRoles.includes(rating),
  ).every((rating) => RATINGS_THAT_DO[rating].some((role) => joiningRoles.includes(role)));
}
