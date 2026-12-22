import { after } from "next/server";
import { announcePreviewActivity } from "@/app/actions/demo-instrumentation";
import { touchStaffSession } from "@/features/accounts/session-activity";
import { isQuietDemoDevice, QUIET_DEMO_COOKIE } from "@/features/demo/quiet-demo-device";
import { STAFF_API_NO_STORE, staffApiRoute } from "@/features/platform/staff-api-route";

const signInAgain = () =>
  Response.json({ error: "authentication_required" }, { status: 401, headers: STAFF_API_NO_STORE });

const isThisTab = (request: Request, sessionId: string | undefined): sessionId is string =>
  sessionId !== undefined && request.headers.get("x-staff-session") === sessionId;

/** Check the server's deadline without treating a background read as activity. */
export const GET = staffApiRoute({
  timedAs: "/api/staff-activity GET",
  run: async ({ request, session, user }) =>
    session.idleRemainingMs !== undefined && isThisTab(request, user.sessionId)
      ? Response.json({ remainingMs: session.idleRemainingMs }, { headers: STAFF_API_NO_STORE })
      : signInAgain(),
});

/** One cookie off the request itself, so the handler reads no ambient request scope. */
function requestCookie(request: Request, name: string): string | undefined {
  for (const pair of (request.headers.get("cookie") ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
  }
  return undefined;
}

/** Record an input for this session, never a passive refresh or another device. */
export const POST = staffApiRoute({
  timedAs: "/api/staff-activity POST",
  run: async ({ request, db, user }) => {
    if (!isThisTab(request, user.sessionId) || !user.userAccountId) return signInAgain();
    const touched = await touchStaffSession(db, {
      sessionId: user.sessionId,
      userAccountId: user.userAccountId,
      personId: user.personId,
      shopId: user.shopId,
    });
    // This touch is the one signal in the product that is a person at a keyboard, so it is also what
    // tells the founder a prospect is using their preview (ADR 20261116-demo-previews). After the
    // response, and never for a browser the founder marked as his own.
    if (touched) {
      const quiet = isQuietDemoDevice(requestCookie(request, QUIET_DEMO_COOKIE));
      if (!quiet) after(() => announcePreviewActivity(user.shopId));
    }
    return touched
      ? new Response(null, { status: 204, headers: STAFF_API_NO_STORE })
      : signInAgain();
  },
});
