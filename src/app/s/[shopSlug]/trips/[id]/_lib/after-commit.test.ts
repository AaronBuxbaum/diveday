import { describe, expect, it, vi } from "vitest";

const captureException = vi.fn(async () => undefined);
vi.mock("@/features/platform/sentry-server", () => ({ sentry: { captureException } }));

const { afterCommit } = await import("./after-commit");

describe("afterCommit", () => {
  it("returns the step's value", async () => {
    expect(await afterCommit("locale", async () => "es-ES")).toBe("es-ES");
    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports a failed step and lets the committed booking stand", async () => {
    const error = new Error("mail down");
    expect(
      await afterCommit("join_mail", async () => {
        throw error;
      }),
    ).toBeUndefined();
    expect(captureException).toHaveBeenCalledWith(error, { tags: { booking_step: "join_mail" } });
  });
});
