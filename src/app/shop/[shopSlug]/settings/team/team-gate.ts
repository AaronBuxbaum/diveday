import { canPersonManageStaffAccounts } from "@/db/accounts/authz";
import type { ActionGate } from "@/features/platform/server-action";

/** The team page's mutations: inviting, roles, removal, emergency contacts and credentials. */
export const TEAM_GATE: ActionGate = {
  allow: canPersonManageStaffAccounts,
  refusal: { notice: "not-authorized", landing: ["settings", "team"] },
};
