// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { signInAtFakeGate, signOutAtFakeGate } from "@/test/fake-session";
import { redirectedTo, requestWith } from "@/test/harness";
import { SENTINEL_DB as DB } from "@/test/sentinel-db";

vi.mock("@/db/accounts/authz", () => ({ canPerson: vi.fn() }));
vi.mock("@/lib/messages/notifications", () => ({ publicAppUrl: vi.fn() }));
vi.mock("@/lib/money/payments/connect", () => ({
  connectProviderFromEnvironment: vi.fn(),
  STRIPE_CONNECT_STATE_COOKIE: "stripe_connect_state",
  stripeConnectCallbackUrl: (host: string) => `${host}/api/stripe/connect/callback`,
}));

import { canPerson } from "@/db/accounts/authz";
import { publicAppUrl } from "@/lib/messages/notifications";
import { connectProviderFromEnvironment } from "@/lib/money/payments/connect";
import { GET } from "./route";

const AUTHORIZE = "https://connect.example/authorize";
const authorizeUrl = vi.fn();
const start = () => GET(new Request("https://dive.day/shop/reef/settings/connect"));

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(DB);
  vi.mocked(canPerson).mockReset().mockResolvedValue(true);
  vi.mocked(publicAppUrl).mockReturnValue("https://dive.day");
  authorizeUrl.mockReset().mockReturnValue(AUTHORIZE);
  vi.mocked(connectProviderFromEnvironment).mockReset().mockReturnValue({
    authorizeUrl,
    exchangeCode: vi.fn(),
    retrieveAccountStatus: vi.fn(),
    deauthorize: vi.fn(),
  });
  signInAtFakeGate("owner", { personId: "person-1", shop: { id: "shop-1", slug: "reef" } });
});

describe("GET settings/connect", () => {
  it("leaves for Stripe with the state it put in the cookie", async () => {
    const jar = requestWith({});
    const response = await start();

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(AUTHORIZE);
    const { state, redirectUri } = authorizeUrl.mock.calls[0]?.[0] ?? {};
    expect(redirectUri).toBe("https://dive.day/api/stripe/connect/callback");
    expect(state).toMatch(/^[0-9a-f-]{36}$/);
    expect(jar.get("stripe_connect_state")?.value).toBe(state);
  });

  it("sends a signed-out caller to sign in", async () => {
    signOutAtFakeGate();
    expect(await redirectedTo(start)).toBe("/sign-in");
    expect(authorizeUrl).not.toHaveBeenCalled();
  });

  it("lands a staffer who may not manage payments on Settings, and starts nothing", async () => {
    vi.mocked(canPerson).mockResolvedValue(false);
    const response = await start();

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://dive.day/shop/reef/settings?notice=not-authorized",
    );
    expect(canPerson).toHaveBeenCalledWith(DB, "shop-1", "person-1", "managePaymentSettings");
    expect(authorizeUrl).not.toHaveBeenCalled();
  });

  it("says so on Settings when Stripe is not configured", async () => {
    authorizeUrl.mockReturnValue(null);
    expect((await start()).headers.get("location")).toBe(
      "https://dive.day/shop/reef/settings?notice=not-configured",
    );
  });
});
