import { NextResponse } from "next/server";
import {
  isDemoQuietKey,
  QUIET_DEMO_COOKIE,
  QUIET_DEMO_COOKIE_MAX_AGE,
  QUIET_DEMO_PARAM,
  quietDemoToken,
} from "@/features/demo/quiet-demo-device";
import { tokenRoute } from "@/features/platform/token-route";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { runtimeMode } from "@/lib/platform/runtime-mode";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/**
 * Mark this browser as the founder's, so a demo he opens from it sends no alert
 * (`src/features/demo/quiet-demo-device.ts`).
 */
export const GET = tokenRoute<string, object>({
  token: (request) => new URL(request.url).searchParams.get(QUIET_DEMO_PARAM),
  // A 404 and a redirect tell a wrong key from a right one, so guesses are
  // throttled the way every other door that checks a secret is.
  throttle: [{ bucket: "demo-quiet", limit: RATE_LIMITS.demoQuiet, by: "address" }],
  open: async ({ token }) => (isDemoQuietKey(token) ? quietDemoToken() : null),
  run: async ({ request, opened: token }) => {
    const response = NextResponse.redirect(new URL("/", request.url), { headers: NO_STORE });
    response.cookies.set(QUIET_DEMO_COOKIE, token, {
      httpOnly: true,
      secure: runtimeMode().secureCookies,
      sameSite: "lax",
      path: "/",
      maxAge: QUIET_DEMO_COOKIE_MAX_AGE,
    });
    return response;
  },
});
