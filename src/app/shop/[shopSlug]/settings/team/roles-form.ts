import { type Role, STAFF_ROLES } from "@/lib/accounts/authz";
import { isOneOf } from "@/lib/platform/is-one-of";

export type { Role };

export function rolesFrom(fields: Record<string, unknown>): Role[] {
  return STAFF_ROLES.filter((role) => fields[`role_${role}`] === "on");
}

export function rolesListed(posted: string): Role[] {
  return posted.split(",").filter((value) => isOneOf(STAFF_ROLES, value));
}
