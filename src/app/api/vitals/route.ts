import { beaconRoute } from "@/features/platform/beacon-route";
import { recordPageSpeed } from "@/features/reports/site-visits";
import { redactCapabilityUrl } from "@/lib/platform/capability-urls";
import { log } from "@/lib/platform/log";
import {
  mutationDurationLogContext,
  normalizeBeaconPath,
  webVitalsLogContext,
} from "@/lib/platform/observability/web-vitals";
import {
  mutationDurationBeaconSchema,
  webVitalsBeaconSchema,
} from "@/lib/platform/observability/web-vitals-beacon";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

/**
 * Where the browser's Core Web Vitals land — DiveDay's own Speed Insights
 * equivalent (ADR 20260806-cloudwatch-rum-and-vitals).
 *
 * Each changed-measurement `sendBeacon` batch becomes one structured log line,
 * and the metric filters in `infra/lib/observability.ts` extract each figure as
 * a CloudWatch metric scored at p75.
 *
 * The endpoint answers 204 to everything it will not act on — a malformed body,
 * a rate-limited caller, an unparseable URL. A performance beacon has no
 * business telling a stranger's browser anything about how it was judged, and
 * `sendBeacon` has no way to read a response in any case.
 */

/** Bodies are a few hundred bytes; this is the guard against the one that isn't. */
const MAX_BODY_BYTES = 8_192;

export const POST = beaconRoute({
  bucket: "web-vitals",
  limit: RATE_LIMITS.webVitalsBeacon,
  maxBytes: MAX_BODY_BYTES,
  record: async (body) => {
    const mutationDurations = mutationDurationBeaconSchema.safeParse(body);
    if (mutationDurations.success) {
      for (const mutation of mutationDurations.data.mutations) {
        log("mutation_duration.reported", "info", mutationDurationLogContext(mutation));
      }
      return;
    }
    const webVitals = webVitalsBeaconSchema.safeParse(body);
    if (!webVitals.success) return;

    // Two steps, in this order, and this is the copy that counts — the client-side redaction is a
    // courtesy to whatever is on the wire, while this is the boundary a waiver/ready/recap token must
    // not cross into a log group.
    const route = redactCapabilityUrl(normalizeBeaconPath(webVitals.data.url));

    log("web_vital.reported", "info", webVitalsLogContext(webVitals.data, route));
    await recordPageSpeed(webVitals.data, route);
  },
});
