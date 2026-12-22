import { listTripIdsInOfflineManifestWindow } from "@/db/trips/trips";
import { buildOfflineManifestCopies } from "@/features/boarding/offline-manifest-snapshots";
import { STAFF_API_NO_STORE, staffApiRoute } from "@/features/platform/staff-api-route";
import { speaksRollCallProtocol } from "@/lib/boarding/roll-call-protocol";
import { nowDate } from "@/lib/time/clock";

// See ADR 20260726-shopwide-offline-manifest-priming: 48 hours covers "today
// and tomorrow" in any shop timezone without depending on a staffer having
// opened that specific trip's live manifest first, while staying well short
// of caching a shop's entire future board on every device that visits it.
const AUTO_SAVE_WINDOW_MS = 48 * 60 * 60 * 1000;

/**
 * This body is a shop's whole 48-hour board — diver names, emergency contacts,
 * readiness blockers — and it must never sit in any cache but the encrypted
 * IndexedDB store it is fetched to fill. `private` keeps it out of a shared
 * proxy; `no-store` keeps it out of the browser's own disk cache and out of a
 * back/forward replay on the shared boat tablet this whole feature runs on.
 */
/**
 * Every scheduled trip in the rolling window — including one already
 * underway, not only ones yet to depart, so a trip mid-charter still gets
 * its after-dive-checkpoint copy auto-saved — serialized the same way a
 * single trip's live manifest page is, so the client can feed each one
 * straight into the existing saveOfflineManifest path unchanged.
 * Staff-session-gated and scoped to the caller's own shop, the same way the
 * per-trip manifest page and its SSE stream are — and gated on the caller's
 * *live* roles, byte-identically to `/api/offline-manifests/identity`. This is
 * the body that made that matter: a staffer removed from the shop kept pulling
 * the whole board from any device for as long as their token lasted.
 *
 * Only for callers that genuinely want the roster: the shop layout's
 * `OfflineManifestAutoSave` and the service worker's `refreshSavedManifests`.
 * A caller that only needs to know *which shop this browser is signed in as*
 * asks `GET /api/offline-manifests/identity` instead, which answers with one
 * string and none of this.
 */
export const GET = staffApiRoute({
  timedAs: "/api/offline-manifests/upcoming GET",
  run: async ({ request, db, shop, user }) => {
    if (!speaksRollCallProtocol(request))
      return Response.json(
        { error: "offline_update_required" },
        { status: 426, headers: STAFF_API_NO_STORE },
      );

    const now = nowDate();
    const tripIds = await listTripIdsInOfflineManifestWindow(
      db,
      shop.id,
      now,
      new Date(now.getTime() + AUTO_SAVE_WINDOW_MS),
    );
    const body = await buildOfflineManifestCopies(db, shop, user.personId, tripIds);
    return Response.json(body, { headers: STAFF_API_NO_STORE });
  },
});
