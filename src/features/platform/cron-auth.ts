import { createHash, timingSafeEqual } from "node:crypto";
import { readEnv } from "@/lib/platform/env";

/**
 * The gate every `/api/cron/*` route opens with: `Authorization: Bearer <CRON_SECRET>` from the cron dispatcher.
 * Fails closed: no `CRON_SECRET` is a 503 `not_configured`, never open; a wrong token is a bodiless 401. Both sides are SHA-256 hashed before `timingSafeEqual`, so neither content nor length leaks by timing.
 * Call before the Sentry check-in, so a probe cannot tell the monitor a tick happened. A plain `Response`: `src/lib` stays framework-free.
 */
export function requireCronSecret(
  request: Request,
  secret: string | undefined = readEnv("CRON_SECRET"),
): Response | null {
  if (!secret) return Response.json({ error: "not_configured" }, { status: 503 });
  const presented = request.headers.get("authorization") ?? "";
  return sameSecret(presented, `Bearer ${secret}`) ? null : new Response(null, { status: 401 });
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function sameSecret(presented: string, expected: string): boolean {
  return timingSafeEqual(digest(presented), digest(expected));
}
