import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { captureException } from "@/test/fake-sentry";
import { instance } from "@/test/narrow";
import { recordActionFailure, recovered } from "./action-failure";

const TRIP = "00000000-0000-4000-8000-0000000000aa";

function driverError(): Error {
  const cause = Object.assign(new Error("canceling statement: Ana Reyes"), { code: "57014" });
  return new Error("Failed query: params: Ana Reyes,\nseizure on dive 2", { cause });
}

const lines = { error: vi.spyOn(console, "error"), warn: vi.spyOn(console, "warn") };

function onlyLine(level: "error" | "warn"): Record<string, unknown> {
  expect(lines[level]).toHaveBeenCalledOnce();
  return JSON.parse(String(lines[level].mock.calls[0]?.[0]));
}

beforeEach(() => {
  lines.error.mockReset().mockImplementation(() => {});
  lines.warn.mockReset().mockImplementation(() => {});
});

describe("recordActionFailure", () => {
  it("logs the action, the ids and the error's class and code, and nothing the error quotes", async () => {
    await recordActionFailure("roll_call", driverError(), {
      severity: "safety",
      shopId: "shop-1",
      tripId: TRIP,
    });
    expect(onlyLine("error")).toEqual({
      time: expect.any(String),
      level: "error",
      event: "safety_action.failed",
      action: "roll_call",
      shopId: "shop-1",
      tripId: TRIP,
      errorName: "Error",
      errorCode: "57014",
    });
  });

  it("names an ordinary failure apart from a safety one", async () => {
    await recordActionFailure("tip_checkout", driverError());
    expect(onlyLine("error")).toMatchObject({ event: "action.failed", action: "tip_checkout" });
  });

  it("warns, never alarms, where the throw is usually a refusal", async () => {
    await recordActionFailure("computer_dives_preview", driverError(), { severity: "warn" });
    expect(onlyLine("warn")).toMatchObject({ event: "action.failed", level: "warn" });
    expect(lines.error).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it("sends Sentry the stack and the tokens, never the message or the cause", async () => {
    const error = driverError();
    await recordActionFailure("roll_call", error, { severity: "safety" });
    expect(captureException).toHaveBeenCalledOnce();
    const [sent, hint] = captureException.mock.calls[0] ?? [];
    expect(sent).toBeInstanceOf(Error);
    const { message, stack, cause } = instance(sent, Error);
    expect(message).toBe("roll_call failed: 57014");
    expect(cause).toBeUndefined();
    expect(stack).toContain("driverError");
    expect(`${message}${stack}`).not.toMatch(/Ana|seizure|params/);
    expect(hint).toEqual({ tags: { action: "roll_call" } });
  });

  it("drops a stack it cannot part from the message", async () => {
    const error = driverError();
    error.stack = "Error: Ana Reyes\n    at somewhere";
    await recordActionFailure("roll_call", error);
    expect(captureException.mock.calls[0]?.[0]).toHaveProperty(
      "stack",
      "Error: roll_call failed: 57014",
    );
  });

  it("still logs when Sentry throws, and never throws itself", async () => {
    captureException.mockImplementation(() => {
      throw new Error("sentry down");
    });
    await expect(recordActionFailure("roll_call", "not an error")).resolves.toBeUndefined();
    expect(onlyLine("error")).toMatchObject({ errorName: "unknown_error" });
  });
});

describe("recovered", () => {
  it("hands back what the work answered and records nothing", async () => {
    await expect(recovered("tip_checkout", null, async () => "url")).resolves.toBe("url");
    expect(lines.error).not.toHaveBeenCalled();
  });

  it.each([
    ["rejects", async () => Promise.reject(driverError())],
    [
      "throws before it returns a promise",
      (): Promise<string> => {
        throw driverError();
      },
    ],
  ])("records and falls back when the work %s", async (_how, work) => {
    await expect(recovered("tip_checkout", null, work)).resolves.toBeNull();
    expect(onlyLine("error")).toMatchObject({ action: "tip_checkout", errorCode: "57014" });
  });

  it("lets a redirect through unrecorded", async () => {
    await expect(
      recovered("tip_checkout", null, async () => redirect("/sign-in")),
    ).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
    expect(lines.error).not.toHaveBeenCalled();
  });
});
