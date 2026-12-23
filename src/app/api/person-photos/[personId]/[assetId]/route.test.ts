import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/harness";
import { EMPTY_DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import { staffSession } from "@/test/staff-session";

vi.mock("@/db/shop-setup/shops", () => ({ getShopById: vi.fn() }));
vi.mock("@/db/accounts/authz", () => ({ canPerson: vi.fn(), loadActiveStaffRoles: vi.fn() }));

vi.mock("@/features/people/person-photo", () => ({ currentPrivatePersonPhoto: vi.fn() }));
vi.mock("@/lib/platform/storage", () => ({
  mediaStorageConfigFromEnvironment: vi.fn(),
  readS3Object: vi.fn(),
}));

import { auth } from "@/db/accounts/auth";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { currentPrivatePersonPhoto } from "@/features/people/person-photo";
import { mediaStorageConfigFromEnvironment, readS3Object } from "@/lib/platform/storage";
import { GET } from "./route";

const assetId = "abcdefghijklmnopqrstuv.jpg";
const personId = "00000000-0000-4000-8000-000000000001";
const params = (asset = assetId) => ({ params: Promise.resolve({ personId, assetId: asset }) });
const request = new Request("https://example.test/api/person-photos/example");
const signIn = (role: "captain" | "diver" = "captain") =>
  vi
    .mocked(auth)
    .mockResolvedValue(
      staffSession({ personId: "staff", shopId: "shop", shopSlug: "reef", roles: [role] }),
    );

beforeEach(() => {
  vi.resetAllMocks();
  signIn();
  vi.mocked(getShopById).mockResolvedValue(aShop({ id: "shop" }));
  vi.mocked(loadActiveStaffRoles).mockResolvedValue(["captain"]);
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
  vi.mocked(currentPrivatePersonPhoto).mockResolvedValue(
    `https://media.example/private-person-photos/${assetId}`,
  );
  vi.mocked(mediaStorageConfigFromEnvironment).mockReturnValue({
    success: true,
    data: {
      bucket: "media",
      region: "us-east-1",
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
      publicUrlBase: "https://media.example",
    },
  });
  vi.mocked(readS3Object).mockResolvedValue({
    ok: true,
    bytes: new ArrayBuffer(1),
    contentType: "image/jpeg",
  });
});

describe("private person photo GET", () => {
  it("returns the current asset to live staff with no shared caching", async () => {
    const response = await GET(request, params());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(currentPrivatePersonPhoto).toHaveBeenCalledWith(expect.anything(), {
      shopId: "shop",
      personId,
      assetId,
    });
    expect(readS3Object).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      prefix: "private-person-photos",
    });
  });

  it("refuses signed-out, revoked, malformed, missing and replaced assets without reading storage", async () => {
    vi.mocked(auth).mockResolvedValueOnce(null);
    expect((await GET(request, params())).status).toBe(404);
    signIn("diver");
    expect((await GET(request, params())).status).toBe(404);
    signIn();
    vi.mocked(loadActiveStaffRoles).mockResolvedValueOnce(null);
    expect((await GET(request, params())).status).toBe(404);
    signIn();
    expect((await GET(request, params("old.jpg"))).status).toBe(404);
    vi.mocked(currentPrivatePersonPhoto).mockResolvedValueOnce(null);
    const missing = await GET(request, params());
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("private, no-store");
    expect(readS3Object).not.toHaveBeenCalled();
  });

  it("does not cache failed storage reads", async () => {
    vi.mocked(readS3Object).mockRejectedValueOnce(new Error("storage failed"));
    const failed = await GET(request, params());
    expect(failed.status).toBe(404);
    expect(failed.headers.get("cache-control")).toBe("private, no-store");
  });
});
