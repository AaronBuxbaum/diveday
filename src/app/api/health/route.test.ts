import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getDb } from "@/db/client";
import "@/test/harness";

// Mocked although the route does not import it — that is the point. A future edit that
// reintroduces a database read here would reintroduce the cost ADR
// 20260919-health-check-does-not-wake-the-database removed, silently and with every test still
// green.

import { connection } from "@/test/fake-next-server";
import { GET } from "./route";

const SHA = "0123456789abcdef0123456789abcdef01234567";

beforeEach(() => {
  vi.mocked(getDb).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(console.error).mockRestore();
  vi.unstubAllEnvs();
});

describe("GET /api/health", () => {
  it("reports ok and the short commit SHA", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", SHA);

    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok", commit: "0123456" });
  });

  /** The load-bearing assertion of the whole route. */
  it("never touches the database, so the probe cannot pin the compute awake", async () => {
    await GET();
    expect(getDb).not.toHaveBeenCalled();
  });

  it("waits for a connection so the probe is never prerendered at build time", async () => {
    await GET();
    expect(connection).toHaveBeenCalledTimes(1);
  });

  it("reports an unknown commit off-platform rather than failing", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok", commit: "unknown" });
  });

  it("never leaks env values in the body", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://app:hunter2@db.internal.example:5432/diveday");

    const body = await (await GET()).text();

    expect(body).not.toContain("db.internal.example");
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("5432");
    // Exactly two fields, so a future edit can't quietly widen the disclosure.
    expect(Object.keys(JSON.parse(body))).toEqual(["status", "commit"]);
  });

  it("discloses only the short SHA, never the full commit", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", SHA);

    const body = z.looseObject({ commit: z.string() }).parse(await (await GET()).json());

    expect(body.commit).toHaveLength(7);
    expect(SHA.startsWith(body.commit)).toBe(true);
  });

  it("forbids caching so no edge can answer 'ok' on a dead deployment's behalf", async () => {
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
