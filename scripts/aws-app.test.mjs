import { describe, expect, it, vi } from "vitest";
import { check, checksFor, moveTo } from "./aws-app.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const good = (url) =>
  checksFor(SHA).find(({ page }) => new URL(url).pathname === page)?.wants ?? "";

describe("check", () => {
  it("passes a release that answers with its own commit, a page, and a working database", async () => {
    const get = vi.fn(good);
    await check("new.example", SHA, { get, pauseMs: 0 });
    expect(get.mock.calls.flat()).toEqual([
      "https://new.example/api/health",
      "https://new.example/",
      "https://new.example/status",
    ]);
  });

  it("waits for a release that is still starting", async () => {
    const get = vi.fn(good).mockImplementationOnce(() => {
      throw new Error("503");
    });
    await expect(check("new.example", SHA, { get, pauseMs: 0 })).resolves.toBeUndefined();
  });

  it.each([
    ["another commit", "/api/health", '{"status":"ok","commit":"fffffff"}'],
    ["a page cut short", "/", "<html>"],
    ["a database that is down", "/status", '<main data-platform-status="degraded"></html>'],
  ])("refuses %s", async (_label, page, answer) => {
    const get = (url) => (new URL(url).pathname === page ? answer : good(url));
    await expect(check("new.example", SHA, { get, pauseMs: 0 })).rejects.toThrow(
      `${page} did not answer`,
    );
  });
});

describe("moveTo", () => {
  const release = (name) => ({ revision: name, commit: name && `${name}-commit` });
  const stack = (live, previous) =>
    Object.entries({
      LiveRevision: live,
      LiveCommit: release(live).commit,
      PreviousRevision: previous,
      PreviousCommit: release(previous).commit,
      SettingsVersion: "v1",
    }).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue }));
  const moved = (live, previous) =>
    stack(live, previous).map((parameter) =>
      parameter.ParameterKey === "SettingsVersion"
        ? { ParameterKey: "SettingsVersion", UsePreviousValue: true }
        : parameter,
    );

  it("sends visitors to the new revision and remembers the one they had", () => {
    expect(moveTo(stack("b", "a"), release("c"))).toEqual(moved("c", "b"));
  });

  it("goes back to the one before, and a second undo is refused", () => {
    expect(moveTo(stack("c", "b"), null)).toEqual(moved("b", ""));
    expect(() => moveTo(stack("b", ""), null)).toThrow("no earlier revision");
  });

  it("does nothing when visitors are already there", () => {
    expect(moveTo(stack("c", "b"), release("c"))).toBeNull();
  });
});
