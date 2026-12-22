// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import { signInAtFakeGate, signOutAtFakeGate } from "@/test/fake-session";
import "@/test/harness";
import { SENTINEL_DB as DB } from "@/test/sentinel-db";
import { redirectedTo } from "@/test/staff-session";
import { type StaffShopRoute, staffShopRoute } from "./staff-shop-route";

vi.mock("@/db/shop-setup/shops", () => ({
  getShopById: vi.fn(async (_db: unknown, id: string) => ({ id, slug: "blue-mantis" })),
}));
vi.mock("@/db/accounts/authz", () => ({ canPerson: vi.fn(async () => true) }));

const URL_ = "http://localhost/shop/blue-mantis/reports/download";

function call(
  route: StaffShopRoute<{ shopSlug: string; id?: string }>,
  params: { shopSlug: string; id?: string } = { shopSlug: "blue-mantis" },
) {
  return route(new Request(URL_), { params: Promise.resolve(params) });
}

const run = vi.fn(async () => new Response("ran", { status: 200 }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(DB);
  signInAtFakeGate("owner", { personId: "person-1", shop: { id: "shop-1", slug: "blue-mantis" } });
});

describe("staffShopRoute", () => {
  it("hands run the request, params, db, the session's shop row and the session", async () => {
    const route = staffShopRoute({ allow: "viewShopReports", refusal: "Owners only.", run });

    const response = await call(route);

    expect(await response.text()).toBe("ran");
    expect(getShopById).toHaveBeenCalledWith(DB, "shop-1");
    expect(canPerson).toHaveBeenCalledWith(DB, "shop-1", "person-1", "viewShopReports");
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { shopSlug: "blue-mantis" },
        db: DB,
        shop: { id: "shop-1", slug: "blue-mantis" },
        session: expect.objectContaining({
          user: expect.objectContaining({ personId: "person-1", shopId: "shop-1" }),
        }),
      }),
    );
  });

  it("sends a signed-out caller to sign in before any read", async () => {
    signOutAtFakeGate();
    const route = staffShopRoute({ allow: "exportShopData", refusal: "Owners only.", run });

    expect(await redirectedTo(() => call(route))).toBe("/sign-in");
    expect(getDb).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("is a 404 under another shop's slug, before the capability is asked", async () => {
    const route = staffShopRoute({ allow: "exportShopData", refusal: "Owners only.", run });

    const response = await call(route, { shopSlug: "rival-reef" });

    expect(response.status).toBe(404);
    expect(canPerson).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("is a 404 when the session's shop row is gone", async () => {
    vi.mocked(getShopById).mockResolvedValueOnce(null);
    const route = staffShopRoute({ run });

    expect((await call(route)).status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses a staffer without the capability with 403 and the route's own words", async () => {
    vi.mocked(canPerson).mockResolvedValueOnce(false);
    const route = staffShopRoute({ allow: "exportShopData", refusal: "Owners only.", run });

    const response = await call(route);

    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Owners only.");
    expect(run).not.toHaveBeenCalled();
  });

  it("sends a staffer without the capability to the notice, inside the session's shop", async () => {
    vi.mocked(canPerson).mockResolvedValue(false);
    const onToday = staffShopRoute({
      allow: "viewShopReports",
      refusal: { notice: "reports-not-authorized" },
      run,
    });
    const onSettings = staffShopRoute({
      allow: "managePaymentSettings",
      refusal: { notice: "not-authorized", landing: ["settings"] },
      run,
    });

    expect(await redirectedTo(() => call(onToday))).toBe(
      "/shop/blue-mantis?notice=reports-not-authorized",
    );
    expect(await redirectedTo(() => call(onSettings))).toBe(
      "/shop/blue-mantis/settings?notice=not-authorized",
    );
    expect(run).not.toHaveBeenCalled();
    vi.mocked(canPerson).mockResolvedValue(true);
  });

  it("takes the session's shop when the route says its URL names none", async () => {
    const route = staffShopRoute<Record<never, never>>({ shopFrom: "session", run });
    const open = () => route(new Request("http://localhost/shop"), { params: Promise.resolve({}) });

    expect((await open()).status).toBe(200);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ shop: { id: "shop-1", slug: "blue-mantis" } }),
    );
    vi.mocked(getShopById).mockResolvedValueOnce(null);
    expect((await open()).status).toBe(404);
    signOutAtFakeGate();
    expect(await redirectedTo(open)).toBe("/sign-in");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("asks no capability when the route declares none", async () => {
    const route = staffShopRoute({ run });

    expect((await call(route)).status).toBe(200);
    expect(canPerson).not.toHaveBeenCalled();
  });

  it("answers the pre-check's refusal before the session is read", async () => {
    const before = vi.fn((_request: Request, params: { id?: string }) =>
      params.id === "bad" ? new Response(null, { status: 403 }) : undefined,
    );
    const route = staffShopRoute<{ shopSlug: string; id?: string }>({ before, run });

    const response = await call(route, { shopSlug: "blue-mantis", id: "bad" });

    expect(response.status).toBe(403);
    expect(before).toHaveBeenCalledWith(expect.any(Request), {
      shopSlug: "blue-mantis",
      id: "bad",
    });
    expect(requireStaffSession).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("goes on to the session when the pre-check passes", async () => {
    const route = staffShopRoute<{ shopSlug: string; id?: string }>({
      before: () => undefined,
      run,
    });

    expect((await call(route, { shopSlug: "blue-mantis", id: "good" })).status).toBe(200);
    expect(requireStaffSession).toHaveBeenCalledTimes(1);
  });
});
