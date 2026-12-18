import { describe, expect, it } from "vitest";
import { auth, type DiveDaySession, getAuth } from "@/db/accounts/auth";
import { authApi } from "@/test/fake-sign-in";
import { request } from "@/test/harness-state";

const SESSION: DiveDaySession = {
  user: {
    personId: "person-1",
    shopId: "shop-1",
    shopSlug: "blue-mantis",
    roles: ["owner"],
    name: "Dana",
    email: "dana@example.invalid",
  },
};

describe("the fake sign-in API", () => {
  it("is what getAuth hands the action, and signs in by default", async () => {
    const { api } = await getAuth();
    expect(api).toBe(authApi);
    const fake = authApi;
    expect(
      await fake.signInDiveDayCredentials({ body: { email: "a@b.c", password: "pw" } }),
    ).toEqual({ pending: false, shopSlug: null });
    expect(await fake.signInDiveDayMagicLink({ body: { token: "t" } })).toEqual({
      pending: false,
      shopSlug: null,
    });
    expect(await fake.completeDiveDaySignIn({ body: { totpCode: "123456" } })).toMatchObject({
      status: "signed_in",
    });
    expect(await fake.cancelDiveDaySignIn({})).toEqual({ cancelled: true });
    expect(authApi.signInDiveDayCredentials).toHaveBeenCalledWith({
      body: { email: "a@b.c", password: "pw" },
    });
  });

  it("starts each test unrecorded and back on its defaults", async () => {
    expect(authApi.signInDiveDayCredentials).not.toHaveBeenCalled();
    authApi.signInDiveDayCredentials.mockResolvedValue({ pending: true, shopSlug: null });
    expect(await authApi.signInDiveDayCredentials({})).toEqual({ pending: true, shopSlug: null });
  });

  it("forgets the previous test's answer", async () => {
    expect(await authApi.signInDiveDayCredentials({})).toEqual({ pending: false, shopSlug: null });
  });

  it("signs the session out, which auth() then reads as nobody", async () => {
    request.session = SESSION;
    expect(await auth()).toBe(SESSION);
    await (await getAuth()).api.signOut({ headers: new Headers() });
    expect(authApi.signOut).toHaveBeenCalledTimes(1);
    expect(await auth()).toBeNull();
  });
});
