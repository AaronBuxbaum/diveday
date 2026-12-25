import { canPersonReadMedicalAlertOnTrip } from "@/db/accounts/authz";
import type { ActionGate } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";

export function medicalAlertGate(bound: { readonly tripId: string }): ActionGate {
  const tripId = uuidParam(bound.tripId);
  return {
    allow: async (db, shopId, personId) =>
      tripId !== undefined && canPersonReadMedicalAlertOnTrip(db, { shopId, personId, tripId }),
    refusal: { notice: "not-authorized", landing: ["trips", bound.tripId, "manifest"] },
  };
}
