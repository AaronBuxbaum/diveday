import { manifestRevision } from "@/db/boarding/manifest-events";
import { STAFF_API_NO_STORE, staffApiRoute } from "@/features/platform/staff-api-route";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * How many changes this departure's manifest has had, asked every few seconds by each open boat screen (ADR
 * 20270102-manifest-revision-polling). A departure that is not this shop's answers zero, as an unchanged one does.
 */
export const GET = staffApiRoute<{ id: string }>({
  run: async ({ params, db, shop }) => {
    const tripId = uuidParam(params.id);
    if (!tripId) return Response.json({ error: "not_found" }, { status: 404 });
    const revision = await manifestRevision(db, shop.id, tripId);
    return Response.json({ revision }, { headers: STAFF_API_NO_STORE });
  },
});
