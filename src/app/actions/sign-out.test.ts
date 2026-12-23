import { expect, it } from "vitest";
import { authApi } from "@/test/fake-sign-in";
import { redirectedTo, requestWith } from "@/test/harness";
import { instance, record } from "@/test/narrow";
import { signOutAction } from "./sign-out";

it("ends the caller's own session, named by the request's cookies, and lands home", async () => {
  requestWith({ headers: { cookie: "session=mine" } });
  expect(await redirectedTo(() => signOutAction())).toBe("/");
  const headers = instance(record(authApi.signOut.mock.calls[0]?.[0]).headers, Headers);
  expect(headers.get("cookie")).toBe("session=mine");
});
