import { expect, it } from "vitest";
import { authApi } from "@/test/fake-sign-in";
import { redirectedTo, requestWith } from "@/test/harness";
import { signOutAction } from "./sign-out";

it("ends the caller's own session, named by the request's cookies, and lands home", async () => {
  requestWith({ headers: { cookie: "session=mine" } });
  expect(await redirectedTo(() => signOutAction())).toBe("/");
  const [call] = authApi.signOut.mock.calls[0] as [{ headers: Headers }];
  expect(call.headers.get("cookie")).toBe("session=mine");
});
