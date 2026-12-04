import { cookies } from "next/headers";
import { CAPABILITY_POLICY } from "@/lib/accounts/capabilities";
import { runtimeMode } from "@/lib/platform/runtime-mode";

/**
 * **The phone a counter link was saved on** (issue #4064). Any phone opens a
 * counter QR; the first to save a step through it claims it
 * (`claimCounterLink`) and keeps the secret in this cookie, scoped to that one
 * link's path, so only that phone is shown the medical answers it saved.
 * HttpOnly: no script on the page ever reads it.
 */
const COUNTER_DEVICE_COOKIE = "diveday_counter_device";

/** The secret this phone keeps for the counter link at `/waivers/<token>`, if any. */
export async function counterDevice(): Promise<string | undefined> {
  return (await cookies()).get(COUNTER_DEVICE_COOKIE)?.value || undefined;
}

/** Keep the claim's secret on this phone, for this link only, while the link can live. */
export async function keepCounterDevice(token: string, device: string): Promise<void> {
  (await cookies()).set(COUNTER_DEVICE_COOKIE, device, {
    httpOnly: true,
    secure: runtimeMode().secureCookies,
    sameSite: "lax",
    path: `/waivers/${token}`,
    // A counter QR's life; the link's own expiry still decides what opens.
    maxAge: CAPABILITY_POLICY.waiver_link.ttlMs / 1000,
  });
}
