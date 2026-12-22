import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkRateLimit, refuseRateLimit } from "@/test/fake-rate-limit";
import { CALLER_IP } from "@/test/fake-request-ip";

const { rateLimitKey } = await import("@/lib/platform/rate-limit");
const { tokenRoute } = await import("./token-route");

const LIVE = "live-token";
const limit = { capacity: 3, refillPerMs: 0 };
const open = vi.fn(async ({ token }: { token: string }) =>
  token === LIVE ? { bookingId: "booking-1" } : null,
);
const run = vi.fn(async (_ask: { opened: { bookingId: string } }) => new Response("the file"));
const throttle = [
  { bucket: "by-address", limit, by: "address" },
  { bucket: "by-token", limit, by: "token" },
] as const;
const GET = tokenRoute({ throttle, open, run });

const request = (query = "") => new Request(`http://localhost/x${query}`);
const call = (token: string) => GET(request(), { params: Promise.resolve({ token }) });

beforeEach(() => {
  open.mockClear();
  run.mockClear();
});

describe("tokenRoute", () => {
  it("answers one uncached 404 for a token that opens nothing, and runs nothing", async () => {
    const response = await call("expired-or-forged");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses an empty token without looking it up", async () => {
    expect((await call("")).status).toBe(404);
    expect(open).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("answers 429, not 404, over the limit, before the token is looked up", async () => {
    refuseRateLimit();
    const response = await call(LIVE);
    expect(response.status).toBe(429);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("retry-after")).toBe("60");
    expect(open).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("spends each named limit, by address and by token, and stops at the first refusal", async () => {
    await call(LIVE);
    expect(checkRateLimit.mock.calls.map(([key]) => key)).toEqual([
      rateLimitKey("by-address", CALLER_IP),
      rateLimitKey("by-token", LIVE),
    ]);

    checkRateLimit.mockClear();
    refuseRateLimit();
    await call(LIVE);
    expect(checkRateLimit).toHaveBeenCalledOnce();
  });

  it("hands run what the token opened", async () => {
    expect(await (await call(LIVE)).text()).toBe("the file");
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      opened: { bookingId: "booking-1" },
      token: LIVE,
    });
  });

  it("reads the token from where the route says, and gives the route's own refusal", async () => {
    const keyed = tokenRoute<{ bookingId: string }, object>({
      token: (asked) => new URL(asked.url).searchParams.get("key"),
      throttle,
      open,
      refused: () => new Response(null, { status: 410 }),
      run,
    });
    const context = { params: Promise.resolve({}) };
    expect((await keyed(request(`?key=${LIVE}`), context)).status).toBe(200);
    expect((await keyed(request("?key=guess"), context)).status).toBe(410);
    expect((await keyed(request(), context)).status).toBe(410);
  });

  it("keeps its refusals when it counts its queries", async () => {
    const counted = tokenRoute({ throttle, open, run, countQueriesAs: "/x/[token]" });
    const refused = await counted(request(), { params: Promise.resolve({ token: "forged" }) });
    expect(refused.status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });
});
