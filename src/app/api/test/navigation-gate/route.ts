import {
  armNavigationGate,
  defineTestRoute,
  releaseNavigationGate,
  testRouteRefused,
} from "@/features/platform/e2e-test-routes";
import { isRecord } from "@/lib/platform/unknown-value";
import { isUuid } from "@/lib/platform/uuid";

// E2E-only synchronization.
export const POST = defineTestRoute(async (request) => {
  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body)) return testRouteRefused();
  const { tripId, action } = body;
  if (typeof tripId !== "string" || !isUuid(tripId)) return testRouteRefused();
  if (action !== "arm" && action !== "release") return testRouteRefused();
  const ok = action === "arm" ? armNavigationGate(tripId) : releaseNavigationGate(tripId);
  return Response.json({ ok }, { status: ok ? 200 : 409 });
});
