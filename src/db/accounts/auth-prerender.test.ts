import { headers } from "next/headers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { fileScopedShopContext } from "@/test/db";
import { connection } from "@/test/fake-next-server";
import "@/test/harness";

// The harness answers for `auth`; this file is about the real one.
const { auth } = await vi.importActual<typeof import("./auth")>("./auth");

fileScopedShopContext();

const request = vi.hoisted(() => ({
  io: vi.fn<() => Promise<void>>(),
  // A real session exercises the idle clock after the prerender boundary.
  getSession: vi.fn(async () => ({ session: { lastHumanActivityAt: new Date(0) } })),
  nowMs: vi.fn(() => 1_800_000_000_000),
}));

// harness-mock-ok: the test holds `io()` open to stand for a suspended prerender; the harness leaves `io` real, and outside a prerender the real one never suspends.
vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  io: request.io,
}));
vi.mock("better-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth")>()),
  betterAuth: () => ({ api: { getSession: request.getSession } }),
}));
vi.mock("@/lib/time/clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/time/clock")>()),
  nowMs: request.nowMs,
}));

afterEach(() => vi.clearAllMocks());

describe("session prerender boundary (#2852, #2854)", () => {
  it("suspends auth initialization and the session clock without blocking prefetches, even when auth is warm", async () => {
    for (let read = 0; read < 2; read++) {
      const boundary = Promise.withResolvers<void>();
      request.io.mockReturnValueOnce(boundary.promise);
      const result = auth();
      // Let pre-boundary async work settle so an accidental early read is visible.
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(request.nowMs).toHaveBeenCalledTimes(read);
      expect(getDb).toHaveBeenCalledTimes(read === 0 ? 0 : 1);
      expect(headers).toHaveBeenCalledTimes(read);
      expect(request.getSession).toHaveBeenCalledTimes(read);
      expect(request.io).toHaveBeenCalledTimes(read + 1);
      expect(connection).not.toHaveBeenCalled();

      boundary.resolve();
      await expect(result).resolves.toBeNull();
      expect(request.nowMs).toHaveBeenCalledTimes(read + 1);
      expect(request.getSession).toHaveBeenCalledTimes(read + 1);
    }
    expect(getDb).toHaveBeenCalledTimes(1);
  });
});
