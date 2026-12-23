import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { bringDemoBoatsAtSeaHome } from "@/db/seed/boat-at-sea";
import { defineTestRoute } from "@/features/platform/e2e-test-routes";
import { moveServerClock } from "@/features/platform/test-clock";
import { fieldOf } from "@/lib/platform/unknown-value";
import { nowDate } from "@/lib/time/clock";

/**
 * Move this server's frozen clock — the one-day simulation's hand on time. Gated like every other
 * `/api/test/*` route (`e2eTestRouteAuthorized`), and the clock module refuses the override
 * outright whenever a real `DATABASE_URL` is configured, so no deployment can be frozen from here
 * even if the gate were misconfigured.
 */
export const GET = defineTestRoute(async () => {
  return NextResponse.json({ now: nowDate().toISOString() });
});

export const POST = defineTestRoute(async (request) => {
  const now = fieldOf(await request.json().catch(() => null), "now");
  const requested = typeof now === "string" ? Date.parse(now) : Number.NaN;
  if (Number.isNaN(requested)) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  // The simulation only ever moves forward: a clock stepping back would let a
  // stage word or a signature stamp land before the event it follows, which is
  // exactly the kind of state the rehearsal exists to refuse.
  if (requested < nowDate().getTime()) {
    return NextResponse.json({ error: "clock_would_move_backwards" }, { status: 409 });
  }
  moveServerClock(new Date(requested));
  // A clock moved past the demo's boat at sea brings her home the way the nightly refresh does,
  // rather than leaving dive 2's count open hours after she was due.
  await bringDemoBoatsAtSeaHome(await getDb(), nowDate());
  return NextResponse.json({ now: nowDate().toISOString() });
});
