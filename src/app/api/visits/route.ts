import { beaconRoute } from "@/features/platform/beacon-route";
import { recordSiteVisit, siteVisitBeaconSchema } from "@/features/reports/site-visits";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

const MAX_BODY_BYTES = 4_096;

export const POST = beaconRoute({
  bucket: "site-visits",
  limit: RATE_LIMITS.siteVisitBeacon,
  maxBytes: MAX_BODY_BYTES,
  record: async (body) => {
    const visit = siteVisitBeaconSchema.safeParse(body);
    if (visit.success) await recordSiteVisit(visit.data);
  },
});
