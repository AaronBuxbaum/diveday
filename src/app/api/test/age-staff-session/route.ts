import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { auth } from "@/db/accounts/auth";
import { getDb } from "@/db/client";
import { accountSessions } from "@/db/schema";
import { defineTestRoute } from "@/features/platform/e2e-test-routes";
import { STAFF_IDLE_LIMIT_MS } from "@/lib/accounts/session-idle";
import { fieldOf } from "@/lib/platform/unknown-value";
import { nowDate } from "@/lib/time/clock";

/** Age only the calling test's session; never enabled with a real database. */
export const POST = defineTestRoute(async (request) => {
  const age = fieldOf(await request.json().catch(() => null), "age");
  if (age !== "idle") return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const user = (await auth())?.user;
  if (!user?.sessionId || !user.userAccountId) return new Response(null, { status: 401 });
  const db = await getDb();
  const rows = await db
    .update(accountSessions)
    .set({ lastHumanActivityAt: new Date(nowDate().getTime() - STAFF_IDLE_LIMIT_MS) })
    .where(
      and(
        eq(accountSessions.id, user.sessionId),
        eq(accountSessions.userAccountId, user.userAccountId),
        eq(accountSessions.shopId, user.shopId),
      ),
    )
    .returning({ id: accountSessions.id });
  return new Response(null, { status: rows.length === 1 ? 204 : 401 });
});
