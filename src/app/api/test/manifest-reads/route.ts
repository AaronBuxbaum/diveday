import {
  clearManifestReadCount,
  defineTestRoute,
  getManifestReadCount,
  resetManifestReadCount,
  testRouteRefused,
} from "@/features/platform/e2e-test-routes";
import { isRecord } from "@/lib/platform/unknown-value";
import { isUuid } from "@/lib/platform/uuid";

/** Test-only observation of roster-read attempts in this E2E worker. */
export const POST = defineTestRoute(async (request) => {
  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body)) return testRouteRefused();
  const { tripId, action } = body;
  if (typeof tripId !== "string" || !isUuid(tripId)) return testRouteRefused();
  if (action === "reset") resetManifestReadCount(tripId);
  else if (action === "clear") clearManifestReadCount(tripId);
  else if (action !== "read") return testRouteRefused();
  return Response.json({ count: getManifestReadCount(tripId) ?? null });
});
