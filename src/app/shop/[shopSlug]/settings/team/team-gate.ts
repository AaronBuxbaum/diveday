import { canPersonManageStaffAccounts } from "@/db/accounts/authz";
import type { ActionGate } from "@/features/platform/server-action";

/**
 * The team page's mutations: inviting, roles, removal, emergency contacts and
 * credentials. Owner/manager work, re-checked against live roles (a demoted
 * staffer's old tab must not still work); a refusal lands on the team page.
 */
export const TEAM_GATE: ActionGate = {
  allow: canPersonManageStaffAccounts,
  refusal: { notice: "not-authorized", landing: ["settings", "team"] },
};
