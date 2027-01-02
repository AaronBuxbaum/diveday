import { manifestChannel } from "@/db/boarding/manifest-events";
import { STAFF_API_NO_STORE, staffApiRoute } from "@/features/platform/staff-api-route";
import { liveEnvironment } from "@/lib/platform/env";
import { liveChannel } from "@/lib/platform/live-channel";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * A short-lived pass to hear this departure's changes at once (ADR 20270102-live-channel-appsync). The channel names
 * the caller's own shop, so another shop's departure yields a channel nothing is ever sent on.
 */
export const GET = staffApiRoute<{ id: string }>({
  run: async ({ params, shop }) => {
    const tripId = uuidParam(params.id);
    if (!tripId) return Response.json({ error: "not_found" }, { status: 404 });
    const live = liveChannel(liveEnvironment());
    if (!live) return new Response(null, { status: 204, headers: STAFF_API_NO_STORE });
    const ticket = await live.ticket(manifestChannel(shop.id, tripId));
    return Response.json(ticket, { headers: STAFF_API_NO_STORE });
  },
});
