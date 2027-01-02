import { beforeEach, describe, expect, it, vi } from "vitest";
import { SHOP_DOOR_COOKIE } from "@/lib/accounts/shop-door-cookie";
import { request, run } from "./proxy.test-support";

const session = vi.hoisted((): { token: string | null; roles: string[] | null } => ({
  token: null,
  roles: null,
}));
vi.mock("better-auth/cookies", () => ({
  getSessionCookie: () => session.token,
  getCookieCache: async () =>
    session.roles && {
      session: { id: "person-1", shopId: "shop-1", shopSlug: "blue-mantis", roles: session.roles },
    },
}));

beforeEach(() => {
  session.token = null;
  session.roles = null;
});

const cookieSet = async (cookie = "") =>
  (await run(request("/pricing", { cookie }))).headers.get("set-cookie");

describe("the shop a signed-in staffer's own door leads to", () => {
  it("is kept for a script to read, on a page no cache may hold", async () => {
    Object.assign(session, { token: "t", roles: ["owner"] });
    const res = await run(request("/pricing"));
    expect(res.headers.get("set-cookie")).toContain(`${SHOP_DOOR_COOKIE}=blue-mantis`);
    expect(res.headers.get("set-cookie")).not.toMatch(/HttpOnly/i);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("is written once, and again when the shop is another one", async () => {
    Object.assign(session, { token: "t", roles: ["owner"] });
    expect(await cookieSet(`${SHOP_DOOR_COOKIE}=blue-mantis`)).toBeNull();
    expect(await cookieSet(`${SHOP_DOOR_COOKIE}=reef-line`)).toContain("blue-mantis");
  });

  it("is dropped with the session", async () => {
    expect(await cookieSet(`${SHOP_DOOR_COOKIE}=blue-mantis`)).toMatch(
      new RegExp(`${SHOP_DOOR_COOKIE}=;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)`, "i"),
    );
    expect(await cookieSet()).toBeNull();
  });

  it("is left alone while the session's cached copy is cold", async () => {
    session.token = "t";
    expect(await cookieSet(`${SHOP_DOOR_COOKIE}=blue-mantis`)).toBeNull();
  });

  it("is never written for somebody who is not staff", async () => {
    Object.assign(session, { token: "t", roles: ["diver"] });
    expect(await cookieSet()).toBeNull();
  });
});
