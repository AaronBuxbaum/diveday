import { z } from "zod";
import { seatOwnerFacts } from "@/features/boarding/ready-page";
import { go, type TokenDoor } from "@/features/platform/token-action";
import {
  checkRateLimit,
  RATE_LIMITS,
  type RateLimitConfig,
  rateLimitKey,
} from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import {
  type AwaitedDb,
  base,
  bounceTarget,
  contextFor,
  type ReadyContext,
  type ReadyContextResult,
  strandedContextFor,
} from "./action-helpers";

/** What every readiness action runs with: the link's booking, opened, and the token that opened it. */
export type ReadyOpened = ReadyContext & { readonly token: string };

type ReadyWriteOpened = ReadyOpened & { readonly personId: string };

/** The readiness link's door: throttled, verified, its booking read (`contextFor`). */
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
 */
export const readyWriteDoor: TokenDoor<z.ZodString, ReadyWriteOpened> = {
  bound: z.string(),
  open: async (token) => {
    const opening = await readyDoor.open(token);
    if (!opening.ok) return opening;
    const diver = seatOwnerFacts(opening.opened.data);
    if (!diver) return { ok: false, landing: go(base(token)) };
    return { ok: true, opened: { ...opening.opened, personId: diver.personId } };
  },
};

/**
 * A door behind one more throttle of its own, asked before the link is read:
 * a cancel, a move ask or a paid seat spends a scarcer budget than the link's
 * shared one, and a throttled bearer is told to wait as the link's own throttle
 * tells them.
 */
export function throttled<Opened extends ReadyOpened>(
  bucket: string,
  limit: RateLimitConfig,
  door: TokenDoor<z.ZodString, Opened>,
): TokenDoor<z.ZodString, Opened> {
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

/** What the called-off card's ask opens: the stranded booking and its shop, nothing more. */
export type StrandedOpened = {
  readonly db: AwaitedDb;
  readonly bookingId: string;
  readonly shopId: string;
  readonly token: string;
};

/**
 * The one door a called-off departure's link opens (`strandedContextFor`),
 * behind the move ask's own budget, whose refusal lands on the ask's card.
 */
export const strandedMoveAskDoor: TokenDoor<z.ZodString, StrandedOpened> = {
  bound: z.string(),
  open: async (token) => {
    const ip = await clientIp();
    if (
      !(await checkRateLimit(rateLimitKey("booking-move-ask", ip), RATE_LIMITS.bookingSelfCancel))
        .allowed
    ) {
      return { ok: false, landing: go(`${base(token)}?error=rate#move-ask`) };
    }
    const opened = await strandedContextFor(token);
    if (!opened.ok) return { ok: false, landing: go(bounceTarget(token, opened.reason)) };
    return {
      ok: true,
      opened: { db: opened.db, bookingId: opened.bookingId, shopId: opened.shopId, token },
    };
  },
};

/**
 * The readiness link's door for an action that answers in place (a photo, a
 * row of the diver's other days): it always opens, with `contextFor`'s answer
 * as it is, so the form words a throttle apart from a dead link.
 */
export const readyAnswerDoor: TokenDoor<z.ZodString, ReadyContextResult & { token: string }> = {
  bound: z.string(),
  open: async (token) => ({ ok: true, opened: { ...(await contextFor(token)), token } }),
};
