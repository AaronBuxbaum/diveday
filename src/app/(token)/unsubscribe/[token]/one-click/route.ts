import { getDb } from "@/db/client";
import { resolveUnsubscribeToken, unsubscribeByToken } from "@/features/messages/unsubscribe";
import { tokenRoute } from "@/features/platform/token-route";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

// A mail client acts on the status code alone and never renders a body.
const answered = () => new Response(null, { status: 200 });

/**
 * RFC 8058 one-click unsubscribe: the target of the `List-Unsubscribe` / `List-Unsubscribe-Post`
 * headers (`src/lib/messages/notifications/ses.ts`), POSTed by the mail client itself with no human
 * confirmation — that is the whole point of the header pair, so unlike the sibling `../page.tsx` (a
 * GET-safe page a diver clicks and then confirms) this acts immediately on a bare POST. Safe to do:
 * the token is a capability the recipient's own inbox holds, a corporate GET-prescanner never
 * triggers a POST, and both mutators below are idempotent — a resend of the same one-click request
 * just re-sets the same opt-out timestamp.
 */
export const POST = tokenRoute({
  // Per IP first (third-pass security N3): a guessed token is a fresh token
  // bucket every time, so only the address limits a flood of guesses.
  throttle: [
    {
      bucket: "unsubscribe-one-click-ip",
      limit: RATE_LIMITS.oneClickUnsubscribeByIp,
      by: "address",
    },
    { bucket: "unsubscribe-one-click", limit: RATE_LIMITS.oneClickUnsubscribe, by: "token" },
  ],
  open: async ({ token }) => resolveUnsubscribeToken(await getDb(), token),
  refused: answered,
  run: async ({ token }) => {
    await unsubscribeByToken(await getDb(), { token });
    return answered();
  },
});
