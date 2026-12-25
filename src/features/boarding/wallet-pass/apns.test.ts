// @vitest-environment node

import { createServer, type Http2Server, type ServerHttp2Stream } from "node:http2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateWalletTestCredentials } from "@/test/wallet-credentials";
import { pushAppleDevice } from "./apns";

const apple = vi.hoisted(() => ({ origin: "" }));
vi.mock("node:http2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:http2")>();
  return { ...actual, connect: () => actual.connect(apple.origin) };
});

const credentials = generateWalletTestCredentials();
let server: Http2Server;
let answer: (stream: ServerHttp2Stream) => void = () => {};
let asked: Record<string, unknown> = {};

beforeEach(async () => {
  vi.stubEnv("APPLE_PASS_TYPE_ID", "pass.app.diveday.test");
  vi.stubEnv("APPLE_TEAM_ID", "TESTTEAM01");
  vi.stubEnv("APPLE_PASS_CERTIFICATE_PEM", credentials.certificate);
  vi.stubEnv("APPLE_PASS_KEY_PEM", credentials.key);
  server = createServer();
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    asked = headers;
    stream.on("error", () => {});
    answer(stream);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  apple.origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await new Promise((resolve) => server.close(resolve));
});

describe("pushAppleDevice", () => {
  it("answers with Apple's status, naming the device and the pass type", async () => {
    answer = (stream) => {
      stream.respond({ ":status": 410 });
      stream.end();
    };
    await expect(pushAppleDevice("a device/token")).resolves.toBe(410);
    expect(asked).toMatchObject({
      ":method": "POST",
      ":path": "/3/device/a%20device%2Ftoken",
      "apns-topic": "pass.app.diveday.test",
      "apns-push-type": "background",
      "apns-priority": "5",
    });
  });

  it("fails when Apple drops the request", async () => {
    answer = (stream) => stream.close(2);
    await expect(pushAppleDevice("token")).rejects.toThrow("wallet_apple_push_failed");
  });

  it("fails when Apple cannot be reached", async () => {
    apple.origin = "http://127.0.0.1:1";
    await expect(pushAppleDevice("token")).rejects.toThrow("wallet_apple_push_failed");
  });

  it("gives up after eight seconds without an answer, and hangs up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const heard = Promise.withResolvers<ServerHttp2Stream>();
    answer = heard.resolve;
    const waited = expect(pushAppleDevice("token")).rejects.toThrow("wallet_apple_push_timeout");
    const stream = await heard.promise;
    const hungUp = new Promise((resolve) => stream.once("close", resolve));
    vi.advanceTimersByTime(8_000);
    await waited;
    await hungUp;
  });

  it("sends nothing without credentials", async () => {
    vi.stubEnv("APPLE_PASS_TYPE_ID", "");
    await expect(pushAppleDevice("token")).rejects.toThrow("apple_wallet_unconfigured");
  });
});
