// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { signInAtFakeGate, signOutAtFakeGate } from "@/test/fake-session";
import "@/test/harness";
import { SENTINEL_DB as DB } from "@/test/sentinel-db";
import { redirectedTo } from "@/test/staff-session";
import { type StaffCallbackContext, staffCallbackRoute } from "./staff-callback-route";

vi.mock("@/db/accounts/authz", () => ({ canPerson: vi.fn(async () => true) }));

const CALLBACK = "https://dive.day/api/integrations/square/callback?state=s1&code=c1";

const run = vi.fn(async (_ctx: StaffCallbackContext) => new Response("ran", { status: 200 }));

function route() {
  return staffCallbackRoute({
    allow: "manageShopSettings",
    refusal: "not-authorized",
    landing: ["settings", "integrations"],
    run,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(DB);
  signInAtFakeGate("owner", { personId: "person-1", shop: { id: "shop-1", slug: "blue-mantis" } });
});

describe("staffCallbackRoute", () => {
  it("hands run the request, db, session and a landing on the route's page", async () => {
    const response = await route()(new Request(CALLBACK));

    expect(await response.text()).toBe("ran");
    expect(canPerson).toHaveBeenCalledWith(DB, "shop-1", "person-1", "manageShopSettings");
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        db: DB,
        session: expect.objectContaining({
          user: expect.objectContaining({ personId: "person-1", shopId: "shop-1" }),
        }),
      }),
    );
    const [ctx] = run.mock.calls[0];
    expect(ctx.request.url).toBe(CALLBACK);
    const landed = new URL(ctx.land("connected").headers.get("location") ?? "");
    expect(landed.origin).toBe("https://dive.day");
    expect(landed.pathname).toBe("/shop/blue-mantis/settings/integrations");
    expect(landed.searchParams.get("notice")).toBe("connected");
  });

  it("sends a signed-out caller to sign in before any read", async () => {
    signOutAtFakeGate();

    expect(await redirectedTo(() => route()(new Request(CALLBACK)))).toBe("/sign-in");
    expect(getDb).not.toHaveBeenCalled();
    expect(canPerson).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("lands a staffer without the capability on the route's page with its refusal notice", async () => {
    vi.mocked(canPerson).mockResolvedValueOnce(false);
    const refusing = staffCallbackRoute({
      allow: "managePaymentSettings",
      refusal: "not-authorized",
      landing: ["settings"],
      run,
    });

    const response = await refusing(new Request(CALLBACK));

    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/shop/blue-mantis/settings");
    expect(location.searchParams.get("notice")).toBe("not-authorized");
    expect(canPerson).toHaveBeenCalledWith(DB, "shop-1", "person-1", "managePaymentSettings");
    expect(run).not.toHaveBeenCalled();
  });
});
