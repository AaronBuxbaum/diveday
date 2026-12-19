import { connection, after as serverAfter } from "next/server";
import { describe, expect, it } from "vitest";
import {
  afterCallbacks,
  after as fakeAfter,
  connection as fakeConnection,
  runAfterCallbacks,
} from "@/test/fake-next-server";

describe("the fake next/server", () => {
  it("is what next/server exports, with the rest of the module real", async () => {
    const server = await import("next/server");
    expect(serverAfter).toBe(fakeAfter);
    expect(connection).toBe(fakeConnection);
    expect(typeof server.NextResponse.json).toBe("function");
    await expect(connection()).resolves.toBeUndefined();
  });

  it("records an after callback without running it, and runs it on request", async () => {
    const ran: string[] = [];
    fakeAfter(() => {
      ran.push("first");
      fakeAfter(async () => {
        ran.push("nested");
      });
    });
    fakeAfter(Promise.resolve().then(() => ran.push("promise")));
    expect(afterCallbacks).toHaveLength(2);
    expect(ran).toEqual([]);
    await runAfterCallbacks();
    expect(ran).toEqual(["first", "promise", "nested"]);
    expect(afterCallbacks).toHaveLength(0);
  });

  it("starts the next test with no calls and no callbacks", () => {
    expect(fakeAfter).not.toHaveBeenCalled();
    expect(fakeConnection).not.toHaveBeenCalled();
    expect(afterCallbacks).toHaveLength(0);
  });
});
