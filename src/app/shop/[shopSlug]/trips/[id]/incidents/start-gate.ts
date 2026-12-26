import { startGate } from "@/db/safety/incident-report-start";
import type { ActionGate } from "@/features/platform/server-action";

export function startIncidentGate({ tripId }: { readonly tripId: string }): ActionGate {
  return {
    allow: async (db, shopId, personId) =>
      (await startGate(db, { shopId, tripId, actorPersonId: personId })) === null,
    refusal: { notice: "not-authorized", landing: ["trips", tripId] },
  };
}
