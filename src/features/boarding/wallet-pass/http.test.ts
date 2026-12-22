// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { getDb } from "@/db/client";
import { bookings, shops, tripsWithDeleted, walletPasses } from "@/db/schema";
import { tokenRoute } from "@/features/platform/token-route";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { setRequestLocale } from "@/test/fake-i18n-request";
import { generateWalletTestCredentials } from "@/test/wallet-credentials";
import { appleWalletRoute, walletDeparture, walletUrlForToken } from "./http";

const ctx = fileScopedShopContext();
const credentials = generateWalletTestCredentials();
beforeEach(() => {
  setRequestLocale("es-ES");
  vi.stubEnv("APPLE_PASS_TYPE_ID", "pass.app.diveday.test");
  vi.stubEnv("APPLE_TEAM_ID", "TESTTEAM01");
  vi.stubEnv("APPLE_PASS_CERTIFICATE_PEM", credentials.certificate);
  vi.stubEnv("APPLE_PASS_KEY_PEM", credentials.key);
  vi.stubEnv("APP_HOST", "https://test.invalid");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function capability() {
  const [booking] = await ctx.db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, ctx.shop.id),
        eq(bookings.status, "booked"),
        eq(tripsWithDeleted.status, "scheduled"),
      ),
    )
    .limit(1);
  const issued = await issueBookingCapability(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: booking.id,
    purpose: "readiness",
    delivered: true,
  });
  if (!issued) throw new Error("expected readiness capability");
  return { token: issued.token, bookingId: booking.id };
}
const request = (agent = "") =>
  new Request("https://test.invalid/ready/redacted/wallet", { headers: { "User-Agent": agent } });

const departure = (asked: Request, token: string, platform?: "apple" | "google") =>
  tokenRoute(walletDeparture("/ready/[token]/wallet", platform))(asked, {
    params: Promise.resolve({ token }),
  });

const passKit = (
  kind: "register" | "unregister" | "latest" | "updated",
  params: Record<string, string>,
  init: RequestInit = {},
) =>
  appleWalletRoute(kind)(
    new Request("https://test.invalid/api/wallet/v1", { method: "POST", ...init }),
    { params: Promise.resolve(params) },
  );

describe("appleWalletRoute", () => {
  const params = {
    deviceLibraryIdentifier: "device-1",
    passTypeIdentifier: "pass.app.diveday.test",
    serialNumber: "0190a0a0-0000-7000-8000-000000000001",
  };

  it.each(["register", "unregister", "latest"] as const)(
    "refuses %s without an ApplePass token before touching the database",
    async (kind) => {
      vi.mocked(getDb).mockClear();
      for (const authorization of ["", "Bearer abcdefghijklmnopqrstuvwx", "ApplePass short"]) {
        const response = await passKit(kind, params, { headers: { authorization } });
        expect(response.status).toBe(401);
      }
      expect(getDb).not.toHaveBeenCalled();
    },
  );

  it("404s a malformed identifier and 400s a missing or oversized registration body", async () => {
    expect((await passKit("updated", { ...params, deviceLibraryIdentifier: "a/b" })).status).toBe(
      404,
    );
    const headers = { authorization: `ApplePass ${"t".repeat(32)}` };
    for (const body of ["", "{", JSON.stringify({ pushToken: "a".repeat(5_000) })])
      expect((await passKit("register", params, { headers, body })).status).toBe(400);
  });

  it("404s a pass nobody issued, whatever token is offered", async () => {
    const headers = { authorization: `ApplePass ${"t".repeat(32)}` };
    expect((await passKit("latest", params, { headers })).status).toBe(404);
  });
});

describe("capability-scoped Wallet routes", () => {
  it("is completely dark with no credential, including the PassKit API and invalid tokens", async () => {
    vi.stubEnv("APPLE_PASS_KEY_PEM", "");
    vi.stubEnv("GOOGLE_WALLET_ISSUER_ID", "");
    expect(walletUrlForToken("private-token")).toBeUndefined();
    expect((await departure(request(), "private-token")).status).toBe(404);
    expect((await passKit("latest", {})).status).toBe(404);
  });
  it("gates the link on configuration and the shop switch, and refuses a wrong capability", async () => {
    expect(walletUrlForToken("private-token")).toBe("/ready/private-token/wallet");
    expect(walletUrlForToken("private-token", false)).toBeUndefined();
    expect((await departure(request(), "wrong-token", "apple")).status).toBe(404);
    const { token } = await capability();
    await ctx.db.update(shops).set({ walletPassesEnabled: false }).where(eq(shops.id, ctx.shop.id));
    expect((await departure(request(), token, "apple")).status).toBe(404);
  });
  it("selects iPhone or a safe fallback and downloads a signed localized archive without leaking the capability", async () => {
    const { token, bookingId } = await capability();
    const selected = await departure(request("iPhone Safari"), token);
    expect(selected.status).toBe(302);
    expect(selected.headers.get("Location")).toBe(`/ready/${token}/wallet/apple`);
    const fallback = await departure(request("Linux"), token);
    expect(fallback.status).toBe(200);
    expect(await fallback.text()).toContain("Agregar a Apple Wallet");
    const downloaded = await departure(request("iPhone Safari"), token, "apple");
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("Content-Type")).toBe("application/vnd.apple.pkpass");
    expect(downloaded.headers.get("Cache-Control")).toContain("no-store");
    expect(downloaded.headers.get("Referrer-Policy")).toBe("no-referrer");
    const files = unzipSync(new Uint8Array(await downloaded.arrayBuffer()));
    const document = strFromU8(files["pass.json"]);
    expect(document).toContain(ctx.shop.name);
    expect(document).not.toContain(token);
    expect(document).not.toContain(bookingId);
    const [pass] = await ctx.db
      .select()
      .from(walletPasses)
      .where(eq(walletPasses.bookingId, bookingId));
    expect(pass.locale).toBe("es-ES");
    const before = JSON.stringify(pass.contentJson);
    expect(before).not.toContain("http");
  });
});
