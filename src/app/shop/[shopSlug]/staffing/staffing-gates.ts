import type { ActionGate } from "@/features/platform/server-action";

export function manageRosterGate(): ActionGate {
  return {
    allow: "manageStaffAccounts",
    refusal: { notice: "not-authorized", landing: ["staffing"] },
  };
}
