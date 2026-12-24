import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it, vi } from "vitest";
import "@/test/fake-next-server";
import "@/test/fake-analytics";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";
import { mintDemoShop } from "@/features/demo/demo-template";
import { fileScopedShopContext } from "@/test/db";
import { requestWith } from "@/test/harness";
import { enterDemoAction } from "./demo";

vi.mock("@/features/demo/demo-template", () => ({ mintDemoShop: vi.fn() }));

fileScopedShopContext();

/** A driver error as drizzle hands it over: the SQLSTATE is one layer down. */
const taken = (constraint: string) =>
  new DrizzleQueryError(
    "insert into ...",
    [],
    Object.assign(new Error("duplicate key"), { code: "23505", constraint }),
  );

async function enterAsDiver() {
  requestWith({ headers: { "x-forwarded-for": "203.0.113.9" } });
  const form = new FormData();
  form.set("role", "diver");
  await enterDemoAction(form);
}

describe("enterDemoAction when a minted identity is already taken", () => {
  it.each(["shops_slug_key", "user_accounts_email_unique"])("mints again (%s)", async (index) => {
    vi.mocked(mintDemoShop)
      .mockReset()
      .mockRejectedValueOnce(taken(index))
      .mockResolvedValue({ slug: "blue-mantis", ownerEmail: "owner@example.com" });
    await expect(enterAsDiver()).rejects.toThrow("REDIRECT:/s/blue-mantis");
    expect(mintDemoShop).toHaveBeenCalledTimes(2);
  });

  it("does not mint again for any other index", async () => {
    vi.mocked(mintDemoShop).mockReset().mockRejectedValue(taken("people_shop_email_unique"));
    await expect(enterAsDiver()).rejects.toThrow("insert into");
    expect(mintDemoShop).toHaveBeenCalledTimes(1);
  });
});
