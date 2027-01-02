import { expect, it } from "vitest";
import { SHOP_DOOR_COOKIE } from "@/lib/accounts/shop-door-cookie";
import { authApi } from "@/test/fake-sign-in";
import { redirectedTo, requestWith } from "@/test/harness";
import { instance, record } from "@/test/narrow";
import { signOutAction } from "./sign-out";

it("ends the caller's own session, named by the request's cookies, and lands home", async () => {
  const jar = requestWith({
    headers: { cookie: "session=mine" },
    cookies: { [SHOP_DOOR_COOKIE]: "blue-mantis" },
  });
  expect(await redirectedTo(() => signOutAction())).toBe("/");
  const headers = instance(record(authApi.signOut.mock.calls[0]?.[0]).headers, Headers);
  expect(headers.get("cookie")).toBe("session=mine");
  expect(jar.get(SHOP_DOOR_COOKIE)).toBeUndefined();
});
