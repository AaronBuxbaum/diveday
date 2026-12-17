import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { describe, expect, it, vi } from "vitest";
import { redirectedTo } from "@/test/harness";
import { revalidateAndRedirect, revalidateWithNotice } from "./navigation";

describe("revalidateAndRedirect", () => {
  it("revalidates the mutated route before redirecting, so the write is visible immediately", async () => {
    expect(
      await redirectedTo(async () =>
        revalidateAndRedirect("/shop/x/trips/1", "/shop/x/trips/1?notice=crew"),
      ),
    ).toBe("/shop/x/trips/1?notice=crew");

    // Ordering is the whole point: revalidatePath must run before redirect,
    // because redirect throws and would otherwise skip the cache invalidation.
    const [revalidated] = vi.mocked(revalidatePath).mock.invocationCallOrder;
    const [redirected] = vi.mocked(redirect).mock.invocationCallOrder;
    expect(revalidated).toBeLessThan(redirected);
    expect(revalidatePath).toHaveBeenCalledTimes(1);
    expect(redirect).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledWith("/shop/x/trips/1");
  });

  it("defaults the redirect destination to the revalidated path", async () => {
    expect(await redirectedTo(async () => revalidateAndRedirect("/shop/x/divers"))).toBe(
      "/shop/x/divers",
    );
    expect(redirect).toHaveBeenCalledWith("/shop/x/divers");
  });
});

describe("revalidateWithNotice", () => {
  it("revalidates the path and lands back on it with the notice and any extra params", async () => {
    expect(
      await redirectedTo(async () =>
        revalidateWithNotice("/shop/x/settings/integrations", "sync-complete", { count: 3 }),
      ),
    ).toBe("/shop/x/settings/integrations?notice=sync-complete&count=3");
    expect(revalidatePath).toHaveBeenCalledWith("/shop/x/settings/integrations");
  });

  it("drops an absent extra and normalises a snake_case refusal to the kebab code", async () => {
    expect(
      await redirectedTo(async () =>
        revalidateWithNotice("/shop/x/settings/export", "test_failed", { reason: undefined }),
      ),
    ).toBe("/shop/x/settings/export?notice=test-failed");
  });
});
