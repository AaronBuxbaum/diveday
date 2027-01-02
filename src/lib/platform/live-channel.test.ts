import { afterEach, describe, expect, it, vi } from "vitest";
import { liveChannel } from "./live-channel";

const HOST = "abc123.appsync-api.us-east-1.amazonaws.com";
const options = {
  credentials: async () => ({
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "secret",
    sessionToken: "token",
  }),
  now: () => new Date("2026-07-21T13:30:00Z"),
};
const open = () => {
  const live = liveChannel({ LIVE_EVENTS_HOST: HOST }, options);
  if (!live) throw new Error("expected a live channel");
  return live;
};

afterEach(() => vi.unstubAllGlobals());

describe("liveChannel", () => {
  it.each([undefined, "", "  "])("is off when the host is %j", (host) => {
    expect(liveChannel({ LIVE_EVENTS_HOST: host }, options)).toBeNull();
  });

  it.each(["evil.example", `https://${HOST}`, `${HOST}.evil.example`])(
    "refuses to sign for %s",
    (host) => {
      expect(() => liveChannel({ LIVE_EVENTS_HOST: host }, options)).toThrow("LIVE_EVENTS_HOST");
    },
  );

  it("hands over a pass signed for one channel, without the secret", async () => {
    const ticket = await open().ticket("/manifest/s/t");
    expect(JSON.parse(ticket.subscribe)).toEqual({
      type: "subscribe",
      id: "live",
      channel: "/manifest/s/t",
      authorization: expect.objectContaining({
        host: HOST,
        "x-amz-security-token": "token",
        authorization: expect.stringContaining(
          "Signature=156203d0e9d03f013d0cb272d80ad8c2678a1fa2430415301d3ccb2ca04985d1",
        ),
      }),
    });
    const [name, header] = ticket.protocols;
    expect(name).toBe("aws-appsync-event-ws");
    const connect = Buffer.from(String(header).replace("header-", ""), "base64url").toString();
    expect(JSON.parse(connect)).toMatchObject({ host: HOST, "x-amz-date": "20260721T133000Z" });
    expect(connect + ticket.subscribe).not.toContain("secret");
  });

  it("sends one event, and fails when the service refuses it", async () => {
    const fetched = vi.fn(async (_url: URL, _init: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", fetched);
    await open().send("/manifest/s/t", '{"revision":4}');
    const [url, init] = fetched.mock.calls[0] ?? [];
    expect(String(url)).toBe(`https://${HOST}/event`);
    expect(init?.body).toBe('{"channel":"/manifest/s/t","events":["{\\"revision\\":4}"]}');
    fetched.mockResolvedValue(new Response(null, { status: 403 }));
    await expect(open().send("/manifest/s/t", "{}")).rejects.toThrow("403");
  });
});
