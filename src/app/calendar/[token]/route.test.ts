import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { userAccounts } from "@/db/schema";
import { issueCalendarFeed } from "@/features/crew-and-boats/calendar-sync";
import { publicAppUrl } from "@/lib/messages/notifications";
import { RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { fileScopedShopContext } from "@/test/db";
import { checkRateLimit, refuseRateLimit } from "@/test/fake-rate-limit";
import { signInAs } from "@/test/harness";
import "@/test/fake-next-server";
import { GET } from "./route";

const ctx = fileScopedShopContext();

const poll = (token: string, host = "dive.day") =>
  GET(new Request(`https://${host}/calendar/${token}`), { params: Promise.resolve({ token }) });

async function ownerFeed() {
  const { personId } = await signInAs("owner");
  const issued = await issueCalendarFeed(ctx.db, {
    shopId: ctx.shop.id,
    personId,
    scope: "shop_trips",
  });
  if (!issued) throw new Error("expected a feed");
  return { token: issued.token, personId };
}

describe("GET /calendar/[token]", () => {
  it("serves the feed uncached, limited by its own token and not the poller's address", async () => {
    const { token } = await ownerFeed();
    const response = await poll(token);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/calendar");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).toContain("BEGIN:VCALENDAR");
    expect(checkRateLimit.mock.calls).toEqual([
      [rateLimitKey("calendar-feed", token), RATE_LIMITS.calendarFeed],
    ]);
  });

  it("links each departure at DiveDay's own address, whatever address the poll came to", async () => {
    const { token } = await ownerFeed();
    const file = (await (await poll(token, "elsewhere.invalid")).text()).replaceAll("\r\n ", "");
    expect(file).toContain(`URL:${publicAppUrl()}/shop/${ctx.shop.slug}/trips/`);
    expect(file).not.toContain("elsewhere.invalid");
  });

  it("answers one 404 for a made-up token and for a staffer whose account ended", async () => {
    const { token, personId } = await ownerFeed();
    expect((await poll("x".repeat(43))).status).toBe(404);
    await ctx.db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, personId));
    expect((await poll(token)).status).toBe(404);
  });

  it("answers 429 over the limit", async () => {
    const { token } = await ownerFeed();
    refuseRateLimit();
    expect((await poll(token)).status).toBe(429);
  });
});
