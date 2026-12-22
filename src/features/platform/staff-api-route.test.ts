import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/harness";
import { auth } from "@/db/accounts/auth";
import { canPerson, loadActiveStaffRoles } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { SENTINEL_DB as DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import { staffSession } from "@/test/staff-session";
import { staffApiRoute } from "./staff-api-route";

vi.mock("@/db/shop-setup/shops", () => ({ getShopById: vi.fn() }));
vi.mock("@/db/accounts/authz", () => ({ canPerson: vi.fn(), loadActiveStaffRoles: vi.fn() }));

const SHOP = aShop({ id: "shop-1", slug: "blue-mantis" });
const session = staffSession({
  personId: "person-1",
  shopId: SHOP.id,
  shopSlug: SHOP.slug,
  roles: ["captain"],
});
const run = vi.fn(async () => Response.json({ ran: true }));

const get = () => new Request("http://localhost/api/x");
const post = (headers: Record<string, string>) =>
  new Request("http://localhost/api/x", { method: "POST", headers });

async function expectRefused(response: Response, status: number, error: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(run).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth).mockResolvedValue(session);
  vi.mocked(getDb).mockResolvedValue(DB);
  vi.mocked(getShopById).mockResolvedValue(SHOP);
  vi.mocked(canPerson).mockResolvedValue(true);
  vi.mocked(loadActiveStaffRoles).mockResolvedValue(["captain"]);
});

describe("staffApiRoute", () => {
  it("hands run the db, the session's shop row, the params and the session", async () => {
    const route = staffApiRoute<{ id: string }>({ run });
    const response = await route(get(), { params: Promise.resolve({ id: "a" }) });
    expect(response.status).toBe(200);
    expect(loadActiveStaffRoles).toHaveBeenCalledWith(DB, "shop-1", "person-1");
    expect(run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        params: { id: "a" },
        db: DB,
        shop: SHOP,
        session,
        user: session.user,
      }),
    );
  });

  it("refuses a caller with no session, or a diver's, before the database", async () => {
    vi.mocked(auth).mockResolvedValueOnce(null);
    await expectRefused(await staffApiRoute({ run })(get()), 401, "authentication_required");
    vi.mocked(auth).mockResolvedValueOnce({ user: { ...session.user, roles: ["diver"] } });
    await expectRefused(await staffApiRoute({ run })(get()), 401, "authentication_required");
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each([null, ["diver"] as const])(
    "refuses a staff token whose live roles are %s",
    async (roles) => {
      vi.mocked(loadActiveStaffRoles).mockResolvedValue(roles && [...roles]);
      await expectRefused(await staffApiRoute({ run })(get()), 401, "authentication_required");
    },
  );

  it("404s a session whose shop is gone", async () => {
    vi.mocked(getShopById).mockResolvedValue(null);
    await expectRefused(await staffApiRoute({ run })(get()), 404, "not_found");
  });

  it("asks the live capability a route names, and refuses without it", async () => {
    vi.mocked(canPerson).mockResolvedValue(false);
    const route = staffApiRoute({ allow: "readMedicalClearanceDocument", run });
    await expectRefused(await route(get()), 403, "forbidden");
    expect(canPerson).toHaveBeenCalledWith(
      DB,
      "shop-1",
      "person-1",
      "readMedicalClearanceDocument",
    );
  });

  it("refuses a write from another site before the session is read", async () => {
    const route = staffApiRoute({ run });
    const foreign: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { origin: "https://attacker.example", host: "localhost" },
    ];
    for (const headers of foreign)
      await expectRefused(await route(post(headers)), 403, "forbidden");
    expect(auth).not.toHaveBeenCalled();
    expect((await route(post({ origin: "http://localhost", host: "localhost" }))).status).toBe(200);
  });

  it("answers the route's own early refusal before anything else", async () => {
    const route = staffApiRoute({ before: () => new Response(null, { status: 503 }), run });
    expect((await route(get())).status).toBe(503);
    expect(auth).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("lets a route reword one refusal and keeps the door's words for the rest", async () => {
    const route = staffApiRoute({
      refused: (reason) => (reason === "no_shop" ? new Response(null, { status: 410 }) : undefined),
      run,
    });
    vi.mocked(getShopById).mockResolvedValueOnce(null);
    expect((await route(get())).status).toBe(410);
    vi.mocked(auth).mockResolvedValueOnce(null);
    await expectRefused(await route(get()), 401, "authentication_required");
  });
});
