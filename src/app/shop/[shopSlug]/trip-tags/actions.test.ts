import { describe, expect, it } from "vitest";
import { listTripLenses } from "@/features/trips/trip-lenses";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo } from "@/test/staff-session";

const ctx = fileScopedShopContext();

import { type SeededStaffRole, signInAs } from "@/test/harness";
import { createTripLensAction, updateTripLensAction } from "./actions";

async function signedInAs(role: SeededStaffRole) {
  await signInAs(role);
  return ctx;
}

describe("trip-tag refusal destinations", () => {
  it("returns a whitespace rename to that tag's editor without changing any tag", async () => {
    const { db, shop } = await signedInAs("owner");
    const before = await listTripLenses(db, shop.id);
    const lens = before[0];
    if (!lens) throw new Error("seed tag missing");
    const form = new FormData();
    form.set("lensId", lens.id);
    form.set("name", "   ");

    const to = new URL(
      await redirectedTo(() => updateTripLensAction(form)),
      "https://diveday.example",
    );
    expect(to.searchParams.get("notice")).toBe("lens-invalid");
    expect(to.searchParams.get("lens")).toBe(lens.id);
    expect(to.hash).toBe(`#tag-${lens.id}`);
    expect(await listTripLenses(db, shop.id)).toEqual(before);
  });

  it("returns a whitespace creation to the new-tag editor without adding a tag", async () => {
    const { db, shop } = await signedInAs("owner");
    const before = await listTripLenses(db, shop.id);
    const form = new FormData();
    form.set("name", "   ");

    const to = new URL(
      await redirectedTo(() => createTripLensAction(form)),
      "https://diveday.example",
    );
    expect(to.searchParams.get("notice")).toBe("lens-invalid");
    expect(to.searchParams.get("lens")).toBe("new");
    expect(to.hash).toBe("#tag-new");
    expect(await listTripLenses(db, shop.id)).toEqual(before);
  });

  it.each(["new", "bad#tag-new", "", "not-a-uuid"])(
    "never reflects malformed update id %j into an editor destination",
    async (id) => {
      const { db, shop } = await signedInAs("owner");
      const before = await listTripLenses(db, shop.id);
      const form = new FormData();
      form.set("lensId", id);
      form.set("name", "Renamed");

      const to = new URL(
        await redirectedTo(() => updateTripLensAction(form)),
        "https://diveday.example",
      );
      expect(to.searchParams.get("notice")).toBe("lens-invalid");
      expect(to.searchParams.get("lens")).toBeNull();
      expect(to.hash).toBe("");
      expect(await listTripLenses(db, shop.id)).toEqual(before);
    },
  );

  it("refuses a captain before routing validation back to a tag editor", async () => {
    const { db, shop } = await signedInAs("captain");
    const before = await listTripLenses(db, shop.id);
    const form = new FormData();
    form.set("lensId", before[0]?.id ?? "");
    form.set("name", "   ");

    expect(await redirectedTo(() => updateTripLensAction(form))).toBe(
      `/shop/${shop.slug}/settings?notice=not-authorized`,
    );
    expect(await listTripLenses(db, shop.id)).toEqual(before);
  });
});
