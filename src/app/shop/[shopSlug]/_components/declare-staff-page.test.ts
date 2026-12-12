import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ order: [] as string[] }));

vi.mock("next/navigation", () => ({
  notFound: () => {
    calls.order.push("notFound");
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("@/features/accounts/session", () => ({
  requireShopSurface: vi.fn(async (shopSlug: string, options: unknown) => {
    calls.order.push(`gate:${shopSlug}:${JSON.stringify(options)}`);
    return { shop: { slug: shopSlug } };
  }),
}));

const { staffPage } = await import("./declare-staff-page");

const ROW = "0b6a3f0e-2d1c-4c3b-9a8e-7f6d5c4b3a21";

beforeEach(() => {
  calls.order.length = 0;
});

describe("staffPage", () => {
  it("gates on the URL's shop, then renders the body with the surface and the read params", async () => {
    const Page = staffPage(
      ({
        surface,
        params,
        searchParams,
      }: {
        surface: { shop: { slug: string } };
        params: { shopSlug: string };
        searchParams: { notice?: string };
      }) => `${surface.shop.slug}|${params.shopSlug}|${searchParams.notice}`,
    );
    const rendered = await Page({
      params: Promise.resolve({ shopSlug: "reef" }),
      searchParams: Promise.resolve({ notice: "saved" }),
    });
    expect(rendered).toBe("reef|reef|saved");
    expect(calls.order).toEqual(["gate:reef:{}"]);
  });

  it("hands the gate and its refusal to requireShopSurface", async () => {
    const allow = async () => true;
    const Page = staffPage(() => "body", { allow, refusal: { notice: "settings-not-authorized" } });
    await Page({ params: Promise.resolve({ shopSlug: "reef" }) });
    expect(calls.order).toEqual(['gate:reef:{"refusal":{"notice":"settings-not-authorized"}}']);
  });

  it("answers an unparseable row id with notFound before the gate runs", async () => {
    const Page = staffPage(
      ({ params }: { params: { shopSlug: string; id: string } }) => params.id,
      {
        uuids: ["id"],
      },
    );
    await expect(
      Page({ params: Promise.resolve({ shopSlug: "reef", id: "not-a-uuid" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(calls.order).toEqual(["notFound"]);
    await expect(Page({ params: Promise.resolve({ shopSlug: "reef", id: ROW }) })).resolves.toBe(
      ROW,
    );
  });

  it("builds a refusal from the route's own segments", async () => {
    const allow = async () => true;
    const Page = staffPage(
      ({ params }: { params: { shopSlug: string; personId: string } }) => params.personId,
      {
        allow,
        refusal: ({ personId }) => ({
          notice: "not-authorized-merge",
          landing: ["divers", personId],
        }),
        uuids: ["personId"],
      },
    );
    await Page({ params: Promise.resolve({ shopSlug: "reef", personId: ROW }) });
    expect(calls.order).toEqual([
      `gate:reef:{"refusal":{"notice":"not-authorized-merge","landing":["divers","${ROW}"]}}`,
    ]);
  });

  it("answers a segment its check refuses with notFound before the gate runs", async () => {
    const Page = staffPage(
      ({ params }: { params: { shopSlug: string; date: string } }) => params.date,
      { segments: { date: (date) => date.startsWith("2026-") } },
    );
    await expect(
      Page({ params: Promise.resolve({ shopSlug: "reef", date: "yesterday" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(calls.order).toEqual(["notFound"]);
    await expect(
      Page({ params: Promise.resolve({ shopSlug: "reef", date: "2026-12-12" }) }),
    ).resolves.toBe("2026-12-12");
  });

  it("cannot be declared over a row segment without naming it", () => {
    const body = ({ params }: { params: { shopSlug: string; tripId: string } }) => params.tripId;
    // @ts-expect-error a page under a [tripId] segment must list it in `uuids`
    staffPage(body);
    // @ts-expect-error `uuids` names only the row segments of this page's params
    staffPage(body, { uuids: ["personId"] });
    expect(typeof staffPage(body, { uuids: ["tripId"] })).toBe("function");
  });
});
