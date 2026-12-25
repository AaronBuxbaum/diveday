import { requireActiveStaffId } from "@/db/accounts/authz";
import type { ActionGate } from "@/features/platform/server-action";

export function inboxStaffGate(): ActionGate {
  return {
    allow: async (db, shopId, personId) =>
      (await requireActiveStaffId(db, shopId, personId)) !== null,
    refusal: { landing: ["inbox"] },
  };
}
