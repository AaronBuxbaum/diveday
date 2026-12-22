import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, it } from "vitest";
import { authApi } from "@/test/fake-sign-in";
import { redirectedTo } from "@/test/harness";
import { authenticate, cancelSignIn, confirmSignIn } from "./actions";

/** The sign-in form's one action. */

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function landing(data: FormData): Promise<string> {
  return redirectedTo(() => authenticate(data));
}

beforeEach(() => {
  authApi.completeDiveDaySignIn.mockResolvedValue({ status: "signed_in", shopSlug: "blue-mantis" });
  authApi.signInDiveDayCredentials.mockResolvedValue({ pending: false, shopSlug: "blue-mantis" });
});

describe("authenticate", () => {
  it("signs in with the typed credentials and lands on the staffer's own shop", async () => {
    expect(
      await landing(form({ email: "owner@example.com", password: "pw", totpCode: " 123456 " })),
    ).toBe("/shop/blue-mantis");
    expect(authApi.signInDiveDayCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { email: "owner@example.com", password: "pw" },
      }),
    );
  });

  it("falls back to /shop when the session names no shop", async () => {
    authApi.signInDiveDayCredentials.mockResolvedValueOnce({ pending: false, shopSlug: null });
    expect(await landing(form({ email: "owner@example.com", password: "pw" }))).toBe("/shop");
  });

  it("returns the staffer to the page the edge bounced them from, inside their shop", async () => {
    expect(
      await landing(
        form({
          email: "owner@example.com",
          password: "pw",
          callbackUrl: "/shop/blue-mantis/trips/abc",
        }),
      ),
    ).toBe("/shop/blue-mantis/trips/abc");
  });

  it("returns a crew member who tapped a boat tag signed out to the tag", async () => {
    const tag = `/b/${"a".repeat(22)}.${"b".repeat(22)}`;
    expect(
      await landing(form({ email: "owner@example.com", password: "pw", callbackUrl: tag })),
    ).toBe(tag);
  });

  it("returns a phone signed out at sea to its saved boats (mobile-dock-04)", async () => {
    expect(
      await landing(
        form({ email: "owner@example.com", password: "pw", callbackUrl: "/offline-manifest" }),
      ),
    ).toBe("/offline-manifest");
    authApi.signInDiveDayCredentials.mockResolvedValueOnce({ pending: true, shopSlug: null });
    expect(
      await landing(
        form({ email: "o@example.com", password: "pw", callbackUrl: "/offline-manifest" }),
      ),
    ).toBe("/sign-in?error=two-factor&callbackUrl=%2Foffline-manifest");
  });

  it("keeps the target through the code step", async () => {
    authApi.signInDiveDayCredentials.mockResolvedValueOnce({ pending: true, shopSlug: null });
    expect(
      await landing(
        form({ email: "o@example.com", password: "pw", callbackUrl: "/shop/blue-mantis/trips" }),
      ),
    ).toBe("/sign-in?error=two-factor&callbackUrl=%2Fshop%2Fblue-mantis%2Ftrips");
    expect(
      await redirectedTo(() =>
        confirmSignIn(form({ totpCode: "123456", callbackUrl: "/shop/blue-mantis/trips" })),
      ),
    ).toBe("/shop/blue-mantis/trips");
  });

  it("honors no foreign target: another origin, another shop or traversal land on the shop home", async () => {
    for (const callbackUrl of [
      "https://evil.example/phish",
      "/shop/other-shop/trips",
      "/shop/blue-mantis/../../evil",
    ])
      expect(await landing(form({ email: "o@example.com", password: "pw", callbackUrl }))).toBe(
        "/shop/blue-mantis",
      );
  });

  it("honors no request-supplied target: a callbackUrl field changes nothing", async () => {
    expect(
      await landing(
        form({
          email: "owner@example.com",
          password: "pw",
          callbackUrl: "https://evil.example/phish",
          redirect: "/shop/other-shop",
        }),
      ),
    ).toBe("/shop/blue-mantis");
  });

  it("never sends a second factor with a password", async () => {
    await landing(form({ email: "owner@example.com", password: "pw", totpCode: "  " }));
    expect(authApi.signInDiveDayCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { email: "owner@example.com", password: "pw" },
      }),
    );
  });

  it("answers a wrong password with the one generic error", async () => {
    authApi.signInDiveDayCredentials.mockRejectedValueOnce(new APIError("UNAUTHORIZED"));
    expect(await landing(form({ email: "owner@example.com", password: "nope" }))).toBe(
      "/sign-in?error=1",
    );
  });

  it("keeps the page a staffer was bounced from through a mistyped password", async () => {
    authApi.signInDiveDayCredentials.mockRejectedValueOnce(new APIError("UNAUTHORIZED"));
    expect(
      await landing(
        form({
          email: "owner@example.com",
          password: "nope",
          callbackUrl: "/shop/blue-mantis/trips/abc",
        }),
      ),
    ).toBe("/sign-in?error=1&callbackUrl=%2Fshop%2Fblue-mantis%2Ftrips%2Fabc");
  });

  it("sends pending credentials to the code step without a dashboard redirect", async () => {
    authApi.signInDiveDayCredentials.mockResolvedValueOnce({ pending: true, shopSlug: null });
    expect(await landing(form({ email: "owner@example.com", password: "pw" }))).toBe(
      "/sign-in?error=two-factor",
    );
  });

  it.each([
    ["invalid_code", "invalid-code"],
    ["restart", "restart"],
    ["rate_limited", "rate-limit"],
  ])("routes the code result %s beside the correct form", async (status, error) => {
    authApi.completeDiveDaySignIn.mockResolvedValueOnce({ status, shopSlug: "" });
    expect(
      await redirectedTo(() =>
        confirmSignIn(
          form({ totpCode: "123456", email: "forged@example.com", password: "never-forward" }),
        ),
      ),
    ).toBe(`/sign-in?error=${error}`);
    expect(authApi.completeDiveDaySignIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { totpCode: "123456" } }),
    );
  });

  it("tries a code that is not text as an empty one, keeping the page", async () => {
    const data = form({ callbackUrl: "/shop/blue-mantis/trips" });
    data.set("totpCode", new File(["x"], "x.txt"));
    authApi.completeDiveDaySignIn.mockResolvedValueOnce({ status: "invalid_code", shopSlug: "" });
    expect(await redirectedTo(() => confirmSignIn(data))).toBe(
      "/sign-in?error=invalid-code&callbackUrl=%2Fshop%2Fblue-mantis%2Ftrips",
    );
    expect(authApi.completeDiveDaySignIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { totpCode: "" } }),
    );
  });

  it("Back cancels the pending sign-in before redirecting", async () => {
    expect(await redirectedTo(() => cancelSignIn())).toBe("/sign-in");
    expect(authApi.cancelDiveDaySignIn).toHaveBeenCalled();
  });

  it("refuses a form that is not three strings the same way, without trying", async () => {
    const data = new FormData();
    data.set("email", new File(["x"], "x.txt"));
    expect(await landing(data)).toBe("/sign-in?error=1");
    expect(authApi.signInDiveDayCredentials).not.toHaveBeenCalled();
  });

  it("lets an error that is not a refusal through", async () => {
    authApi.signInDiveDayCredentials.mockRejectedValueOnce(new Error("database down"));
    await expect(authenticate(form({ email: "a@b.c", password: "pw" }))).rejects.toThrow(
      "database down",
    );
  });
});
