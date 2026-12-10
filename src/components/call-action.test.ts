import { notFound, redirect } from "next/navigation";
import { describe, expect, it } from "vitest";
import { callAction } from "./call-action";

function thrown(run: () => never): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

describe("callAction", () => {
  it("answers the action's value", async () => {
    await expect(callAction(async () => 3)).resolves.toEqual({ ok: true, value: 3 });
  });

  it("answers a failure when the action throws an ordinary error", async () => {
    await expect(
      callAction(async () => {
        throw new Error("network");
      }),
    ).resolves.toEqual({ ok: false });
  });

  it.each([
    ["a sign-in redirect", () => redirect("/sign-in")],
    ["a not-found", () => notFound()],
  ])("lets %s through", async (_name, unwind) => {
    const sentinel = thrown(unwind);
    await expect(
      callAction(async () => {
        throw sentinel;
      }),
    ).rejects.toBe(sentinel);
  });
});
