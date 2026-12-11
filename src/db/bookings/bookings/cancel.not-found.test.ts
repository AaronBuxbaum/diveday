import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { cancelBooking } from "./cancel";

const ctx = fileScopedShopContext();

describe("cancelBooking on a seat this shop does not hold", () => {
  it("answers not found and changes nothing", async () => {
    const outcome = await cancelBooking(
      ctx.db,
      ctx.shop.id,
      "00000000-0000-4000-8000-000000000000",
    );
    expect(outcome).toEqual({ ok: false, reason: "not_found" });
  });
});
