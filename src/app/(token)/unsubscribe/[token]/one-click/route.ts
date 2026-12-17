import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { unsubscribeByToken } from "@/features/messages/unsubscribe";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

/**
 * RFC 8058 one-click unsubscribe: the target of the `List-Unsubscribe` / `List-Unsubscribe-Post`
 * headers (`src/lib/messages/notifications/ses.ts`), POSTed by the mail client itself with no human
 * confirmation — that is the whole point of the header pair, so unlike the sibling `../page.tsx` (a
 * GET-safe page a diver clicks and then confirms) this acts immediately on a bare POST. Safe to do:
 * the token is a capability the recipient's own inbox holds, a corporate GET-prescanner never
 * triggers a POST, and both mutators below are idempotent — a resend of the same one-click request
 * just re-sets the same opt-out timestamp.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await params;
  // Per IP first (third-pass security N3): a guessed token is a fresh token
  // bucket every time, so only the address limits a flood of guesses.
  const ip = await clientIp(request.headers);
  const byIp = await checkRateLimit(
    rateLimitKey("unsubscribe-one-click-ip", ip),
    RATE_LIMITS.oneClickUnsubscribeByIp,
  );
  if (!byIp.allowed) return new NextResponse(null, { status: 429 });
  const limit = await checkRateLimit(
    rateLimitKey("unsubscribe-one-click", token),
    RATE_LIMITS.oneClickUnsubscribe,
  );
  if (!limit.allowed) return new NextResponse(null, { status: 429 });

  await unsubscribeByToken(await getDb(), { token });
  // A mail client acts on the status code alone and never renders a body.
  return new NextResponse(null, { status: 200 });
}
