import { ALL_ROLES, isRole, type Role } from "@/lib/accounts/authz";
import type { StaffTranslator } from "./staff-messages";

/**
 * The word for one role code, for the callers that hold *strings* rather than
 * `Role` — `effectiveCrewRoles` hands back whatever the roster recorded, and a
 * per-trip job and a standing role are both in there.
 *
 * An unrecognised code renders as itself. It cannot happen through the schema,
 * and a crew member whose role silently vanished off a roll-call sheet would be
 * worse than one whose role reads oddly.
 */
export function staffRoleLabel(t: StaffTranslator, role: string): string {
  return isRole(role) ? t(`settings.team.roleLabels.${role}`) : role;
}

/**
 * Every role, in the reader's own words, keyed by code — for the Team page's
 * checkbox list, which needs the whole vocabulary rather than one person's
 * slice of it.
 */
export function staffRoleLabelRecord(t: StaffTranslator): Record<Role, string> {
  const labels = {} as Record<Role, string>;
  for (const role of ALL_ROLES) labels[role] = t(`settings.team.roleLabels.${role}`);
  return labels;
}

/** Every role a person holds, in the reader's own words, ready to join. */
export function staffRoleLabels(t: StaffTranslator, roles: readonly string[]): string[] {
  return roles.map((role) => staffRoleLabel(t, role));
}

/**
 * The day's job with the professional rating it does not already say beside
 * it: "Divemaster (Assistant Instructor)". With no rating to add
 * it is exactly the job, never an empty bracket.
 */
export function staffJobWithRatings(
  t: StaffTranslator,
  roles: readonly string[],
  ratings: readonly string[],
): string {
  const job = staffRoleLabels(t, roles).join(", ");
  if (ratings.length === 0) return job;
  return t("settings.team.jobWithRatings", {
    job,
    ratings: staffRoleLabels(t, ratings).join(", "),
  });
}
