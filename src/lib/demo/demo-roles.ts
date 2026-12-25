import { DEMO_CAST } from "@/content/sample-day";
import type { DiverMessageKey } from "@/i18n/messages";
import type { Role } from "@/lib/accounts/authz";

/**
 * The five demo roles a visitor can experience DiveDay as. Shared between the
 * in-app role switcher (`DemoBanner`, on every `/shop/[shopSlug]` page of a
 * demo tenant) and the landing page's pre-entry role picker, so the roster
 * can never drift between "switch to" and "enter as."
 */
export const DEMO_ROLE_IDS = ["owner", "instructor", "divemaster", "captain", "diver"] as const;

export type DemoRoleId = (typeof DEMO_ROLE_IDS)[number];

/** Each role with the name the demo seats in it; the role's own words are in the `demo` namespace. */
export const DEMO_ROLE_META: { id: DemoRoleId; name: string }[] = DEMO_ROLE_IDS.map((id) => ({
  id,
  name: DEMO_CAST[id],
}));

export const DEMO_ROLE_KEYS: Record<DemoRoleId, { title: DiverMessageKey }> = {
  owner: { title: "demo.roles.owner.title" },
  instructor: { title: "demo.roles.instructor.title" },
  divemaster: { title: "demo.roles.divemaster.title" },
  captain: { title: "demo.roles.captain.title" },
  diver: { title: "demo.roles.diver.title" },
};

const WORN_BY: readonly (readonly [Role, DemoRoleId])[] = [
  ["owner", "owner"],
  ["manager", "owner"],
  ["instructor", "instructor"],
  ["divemaster", "divemaster"],
  ["captain", "captain"],
];

/** Which demo role the switcher shows as worn by someone holding these roles. */
export function demoRoleFor(roles: readonly Role[]): DemoRoleId {
  return WORN_BY.find(([held]) => roles.includes(held))?.[1] ?? "diver";
}
