import { z } from "zod";
import { go, type TokenDoor } from "@/features/platform/token-action";
import { checkRateLimit, type RateLimitConfig, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { base, bounceTarget, contextFor, type ReadyContext } from "./action-helpers";

/** What every readiness action runs with: the link's booking, opened, and the token that opened it. */
export type ReadyOpened = ReadyContext & { readonly token: string };

/**
 * The readiness link's door: throttled, verified, its booking read
 * (`contextFor`). A throttled bearer is told to wait; a dead link lands on the
 * plain "unavailable" page.
 */
export const readyDoor: TokenDoor<z.ZodString, ReadyOpened> = {
  bound: z.string(),
  open: async (token) => {
    const opened = await contextFor(token);
    if (!opened.ok) return { ok: false, landing: go(bounceTarget(token, opened.reason)) };
    return { ok: true, opened: { ...opened, token } };
  },
};

/**
 * The door for a write onto the diver record: refused while the seat is held.
 * The page draws none of these forms for a held seat; this is the server's
 * half, for a hand-made post. Staff confirm who it is, and the forms come back.
 */
export const readyWriteDoor: TokenDoor<z.ZodString, ReadyOpened> = {
  bound: z.string(),
  open: async (token) => {
    const opening = await readyDoor.open(token);
    if (opening.ok && opening.opened.data.identityHeld) {
      return { ok: false, landing: go(base(token)) };
    }
    return opening;
  },
};

/**
 * A door behind one more throttle of its own, asked before the link is read:
 * a cancel, a move ask or a paid seat spends a scarcer budget than the link's
 * shared one, and a throttled bearer is told to wait as the link's own throttle
 * tells them.
 */
export function throttled(
  bucket: string,
  limit: RateLimitConfig,
  door: TokenDoor<z.ZodString, ReadyOpened>,
): TokenDoor<z.ZodString, ReadyOpened> {
  return {
    bound: door.bound,
    open: async (token) => {
      const ip = await clientIp();
      if (!(await checkRateLimit(rateLimitKey(bucket, ip), limit)).allowed) {
        return { ok: false, landing: go(bounceTarget(token, "rate_limited")) };
      }
      return door.open(token);
    },
  };
}
