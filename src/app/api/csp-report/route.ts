import { beaconRoute } from "@/features/platform/beacon-route";
import { parseCspReports } from "@/features/platform/csp-reports";
import { log } from "@/lib/platform/log";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

/**
 * Where a browser posts what the Content-Security-Policy blocked.
 * One line per violation, and the metric filter in `infra/lib/observability.ts`
 * counts and alarms on them.
 *
 * The policy is enforced, so everything arriving here is a load the browser
 * refused: a page the policy broke, or someone else's script (an extension, a
 * bot) tripping it. The `source` field tells the two apart.
 *
 * Shaped like `api/vitals`, for the same reasons: public and unauthenticated by
 * necessity (the report comes from a stranger's browser), answering 204 to
 * everything it will not act on, rate-limited per IP because every accepted
 * report costs a CloudWatch log line. What it does *not* share is the beacon's
 * looseness about content — see `src/features/platform/csp-reports.ts` for the fields
 * deliberately dropped, `script-sample` above all.
 */

/** A violation report is a few hundred bytes; this is the guard against the one that isn't. */
const MAX_BODY_BYTES = 16_384;

/** One posted body can carry a batch; this bounds what one caller can write. */
const MAX_REPORTS_PER_BODY = 20;

export const POST = beaconRoute({
  bucket: "csp-report",
  limit: RATE_LIMITS.cspReport,
  maxBytes: MAX_BODY_BYTES,
  record: (body) => {
    for (const violation of parseCspReports(body).slice(0, MAX_REPORTS_PER_BODY)) {
      log("security.csp_violation", "warn", { ...violation });
    }
  },
});
