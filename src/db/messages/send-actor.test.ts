import { headers } from "next/headers";
import { describe, expect, it, vi } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { signInAs } from "@/test/harness";
import { currentSendActor, sentByFor } from "./send-actor";

// `better-auth` is what makes the auth module expensive to load, so its first load is the probe.
const authLibrary = vi.hoisted(() => ({ loaded: vi.fn() }));
vi.mock("better-auth", async (importOriginal) => {
  authLibrary.loaded();
  return importOriginal();
});

const ctx = fileScopedShopContext();

describe("notification send actor", () => {
  it("loads auth only once there is a request to ask about", async () => {
    vi.mocked(headers).mockRejectedValueOnce(new Error("outside a request"));
    expect(await currentSendActor()).toBeNull();
    expect(authLibrary.loaded).not.toHaveBeenCalled();

    expect(await currentSendActor()).toBeNull();
    expect(authLibrary.loaded).toHaveBeenCalled();
  });

  it("attributes an authenticated staff request only to its own shop", async () => {
    const { personId } = await signInAs("owner");
    const actor = await currentSendActor();
    expect(actor).toEqual({ personId, shopId: ctx.shop.id });
    expect(sentByFor(actor, { shopId: ctx.shop.id })).toBe(personId);
    expect(sentByFor(actor, { shopId: "another" })).toBeNull();
  });

  it("does not attribute a non-staff session", async () => {
    await signInAs("owner", { claims: { roles: ["diver"] } });
    expect(await currentSendActor()).toBeNull();
  });
});
