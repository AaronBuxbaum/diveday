import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { requireShopSurface } from "@/features/accounts/session";
import { signInAtFakeGate } from "@/test/fake-session";
import { NotFound, redirectedTo } from "@/test/harness";
import { SENTINEL_DB } from "@/test/sentinel-db";
import { staffPage } from "./declare-staff-page";

const ROW = "0b6a3f0e-2d1c-4c3b-9a8e-7f6d5c4b3a21";

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  signInAtFakeGate("captain", { shop: { slug: "reef" } });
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
    expect(requireShopSurface).toHaveBeenCalledExactlyOnceWith("reef", {});
  });

  it("renders nothing at another shop's address", async () => {
    const body = vi.fn(() => "body");
    const Page = staffPage(body);
    await expect(Page({ params: Promise.resolve({ shopSlug: "atoll" }) })).rejects.toBeInstanceOf(
      NotFound,
    );
    expect(body).not.toHaveBeenCalled();
  });

  it("holds the page behind its gate, and sends a refused reader to its refusal", async () => {
    const allow = vi.fn(async () => true);
    const Page = staffPage(() => "body", { allow, refusal: { notice: "settings-not-authorized" } });
    const params = Promise.resolve({ shopSlug: "reef" });
    await expect(Page({ params })).resolves.toBe("body");
    allow.mockResolvedValueOnce(false);
    expect(await redirectedTo(() => Page({ params }))).toBe(
      "/shop/reef?notice=settings-not-authorized",
    );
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
    ).rejects.toBeInstanceOf(NotFound);
    expect(requireShopSurface).not.toHaveBeenCalled();
    await expect(Page({ params: Promise.resolve({ shopSlug: "reef", id: ROW }) })).resolves.toBe(
      ROW,
    );
  });

  it("builds a refusal from the route's own segments", async () => {
    const Page = staffPage(
      ({ params }: { params: { shopSlug: string; personId: string } }) => params.personId,
      {
        allow: async () => false,
        refusal: ({ personId }) => ({
          notice: "not-authorized-merge",
          landing: ["divers", personId],
        }),
        uuids: ["personId"],
      },
    );
    const page = () => Page({ params: Promise.resolve({ shopSlug: "reef", personId: ROW }) });
    expect(await redirectedTo(page)).toBe(`/shop/reef/divers/${ROW}?notice=not-authorized-merge`);
  });

  it("answers a segment its check refuses with notFound before the gate runs", async () => {
    const Page = staffPage(
      ({ params }: { params: { shopSlug: string; date: string } }) => params.date,
      { segments: { date: (date) => date.startsWith("2026-") } },
    );
    await expect(
      Page({ params: Promise.resolve({ shopSlug: "reef", date: "yesterday" }) }),
    ).rejects.toBeInstanceOf(NotFound);
    expect(requireShopSurface).not.toHaveBeenCalled();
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
