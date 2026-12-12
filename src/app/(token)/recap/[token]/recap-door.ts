import { z } from "zod";
import { openRecapSeat } from "@/db/after-the-dive/recap-links";
import { getDb } from "@/db/client";
import { go, type TokenDoor } from "@/features/platform/token-action";
import { checkRateLimit, type RateLimitConfig, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

/** What a recap action runs with: the booking the link names, and the recap page. */
export type RecapOpened = {
  readonly shopId: string;
  readonly bookingId: string;
  readonly back: string;
};

/**
 * The recap link's door, one per act: the act's per-IP budget before the token
 * is verified (so it throttles guessing, not only a known link), then the
 * booking the link names, then the act's per-booking budget. Every refusal
 * lands on the recap with the act's one error word (`refused`, as
 * `review=error`).
 */
export function recapDoor(
  act: string,
  limits: { byIp: RateLimitConfig; byBooking: RateLimitConfig },
  refused: string,
): TokenDoor<z.ZodString, RecapOpened> {
  return {
    bound: z.string(),
    open: async (token) => {
      const back = `/recap/${token}`;
      const closed = { ok: false as const, landing: go(`${back}?${refused}`) };
      const ip = await clientIp();
      if (!(await checkRateLimit(rateLimitKey(`recap-${act}-ip`, ip), limits.byIp)).allowed) {
        return closed;
      }
      const seat = await openRecapSeat(await getDb(), token);
      if (!seat) return closed;
      const { shopId, bookingId } = seat;
      if (
        !(await checkRateLimit(rateLimitKey(`recap-${act}-booking`, bookingId), limits.byBooking))
          .allowed
      ) {
        return closed;
      }
      return { ok: true, opened: { shopId, bookingId, back } };
    },
  };
}
