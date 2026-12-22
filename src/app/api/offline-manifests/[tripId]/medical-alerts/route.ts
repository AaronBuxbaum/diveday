import { medicalAlertsForOfflineSave } from "@/db/safety/medical-alerts";
import { STAFF_API_NO_STORE, staffApiRoute } from "@/features/platform/staff-api-route";
import { speaksRollCallProtocol } from "@/lib/boarding/roll-call-protocol";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * **The medical alerts' words for one departure's offline copy** (H-20261023-medical-alert-for-the
 * amendment). The only way the words reach a device copy: a
 * permitted reader (the owner, a manager, or crew a manager put on this
 * departure, `canPersonReadMedicalAlertOnTrip`) taps save-for-offline on the
 * departure's manifest, and the page puts what this answers onto the copy it
 * already holds (`saveOfflineMedicalAlerts`). The page payload and the
 * background board (`/api/offline-manifests/upcoming`) never carry them.
 *
 * Handing the words out is a read, so it is recorded here, on the server and
 * online: one `medical_alert_saved_offline` line per diver on the departure,
 * at most one per reader, diver and departure in ten minutes. Opening the
 * copy at sea writes nothing more.
 *
 * POST, not GET: it writes the trail, and nothing should prefetch or replay
 * it. A request from another site is refused before anything is read
 * (`isCrossSiteHeaders`): a route handler gets no server-action origin check.
 * Every refusal says nothing about whether an alert exists.
 */
export const POST = staffApiRoute<{ tripId: string }>({
  run: async ({ request, params, db, shop, user }) => {
    if (!speaksRollCallProtocol(request))
      return Response.json(
        { error: "offline_update_required" },
        { status: 426, headers: STAFF_API_NO_STORE },
      );
    const tripId = uuidParam(params.tripId);
    if (!tripId)
      return Response.json({ error: "not_found" }, { status: 404, headers: STAFF_API_NO_STORE });
    // Live roles and the live roster, re-read there: the session's roles are
    // whatever the token was stamped with.
    const handed = await medicalAlertsForOfflineSave(db, {
      shopId: shop.id,
      tripId,
      readerId: user.personId,
    });
    if (!handed.ok) {
      return Response.json(
        { error: handed.reason },
        { status: handed.reason === "not_found" ? 404 : 403, headers: STAFF_API_NO_STORE },
      );
    }
    return Response.json(handed.body, { headers: STAFF_API_NO_STORE });
  },
});
