import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateWalletTestCredentials } from "@/test/wallet-credentials";
import { POST } from "./route";

const credentials = generateWalletTestCredentials();
const SECRETS = "authenticationToken=private-secret /ready/another-secret";

function deviceLog(body = JSON.stringify({ logs: [SECRETS] })) {
  return POST(new Request("https://test.invalid/api/wallet/v1/log", { method: "POST", body }));
}

const lines = () => JSON.stringify(vi.mocked(console.log).mock.calls);

beforeEach(() => {
  vi.stubEnv("APPLE_PASS_TYPE_ID", "pass.app.diveday.test");
  vi.stubEnv("APPLE_TEAM_ID", "TESTTEAM01");
  vi.stubEnv("APPLE_PASS_CERTIFICATE_PEM", credentials.certificate);
  vi.stubEnv("APPLE_PASS_KEY_PEM", credentials.key);
  vi.stubEnv("APP_HOST", "https://test.invalid");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/wallet/v1/log", () => {
  it("counts a device log and never forwards its body", async () => {
    expect((await deviceLog()).status).toBe(200);
    expect(lines()).toContain("wallet_pass.device_log_received");
    expect(lines()).not.toContain("secret");
  });

  it("writes nothing while Apple Wallet is not configured", async () => {
    vi.stubEnv("APPLE_PASS_KEY_PEM", "");
    expect((await deviceLog()).status).toBe(200);
    expect(lines()).toBe("[]");
  });

  it("writes nothing for a body that is not JSON", async () => {
    expect((await deviceLog(SECRETS)).status).toBe(200);
    expect(lines()).toBe("[]");
  });

  it("stops writing once one address has spent its hour", async () => {
    for (let sent = 0; sent < 70; sent += 1) expect((await deviceLog()).status).toBe(200);
    const written = vi.mocked(console.log).mock.calls.length;
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThanOrEqual(60);
  });
});
