import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkRateLimit, refuseRateLimit } from "@/test/fake-rate-limit";
import { CALLER_IP } from "@/test/fake-request-ip";

vi.mock("@/features/platform/log-shipping", () => ({ flushLogs: vi.fn() }));

const { flushLogs } = await import("@/features/platform/log-shipping");
const { rateLimitKey } = await import("@/lib/platform/rate-limit");
const { beaconRoute } = await import("./beacon-route");

const record = vi.fn();
const limit = { capacity: 3, refillPerMs: 0 };
const spec = { bucket: "a-beacon", limit, maxBytes: 32, record };
const POST = beaconRoute(spec);

function beacon(body: string, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/beacon", { method: "POST", body, headers });
}

async function expectSilentRefusal(request: Request) {
  const response = await POST(request);
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
  expect(record).not.toHaveBeenCalled();
  expect(flushLogs).not.toHaveBeenCalled();
}

beforeEach(() => {
  record.mockClear();
  vi.mocked(flushLogs).mockClear();
});

describe("beaconRoute", () => {
  it("records the parsed body, flushes and answers 204", async () => {
    const response = await POST(beacon('{"a":1}'));
    expect(response.status).toBe(204);
    expect(record).toHaveBeenCalledExactlyOnceWith({ a: 1 });
    expect(flushLogs).toHaveBeenCalledOnce();
    expect(checkRateLimit).toHaveBeenCalledWith(rateLimitKey("a-beacon", CALLER_IP), limit);
  });

  it("answers a caller over the limit the same way, before reading the body", async () => {
    refuseRateLimit();
    const request = beacon('{"a":1}');
    await expectSilentRefusal(request);
    expect(request.bodyUsed).toBe(false);
  });

  it("refuses on a stated length past the cap, before reading the body", async () => {
    const request = beacon("{}", { "content-length": "33" });
    await expectSilentRefusal(request);
    expect(request.bodyUsed).toBe(false);
  });

  it.each([
    ["an oversized body that states no length", JSON.stringify("x".repeat(40))],
    ["a malformed body", "{not json"],
    ["an empty body", ""],
  ])("answers %s the same way", async (_name, body) => {
    await expectSilentRefusal(beacon(body));
  });

  it("gives an accepted and a refused beacon one answer when the route names another", async () => {
    const named = beaconRoute({ ...spec, answer: 200 });
    expect((await named(beacon("{}"))).status).toBe(200);
    expect((await named(beacon("{"))).status).toBe(200);
  });
});
