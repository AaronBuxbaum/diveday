import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/harness";
import "@/test/fake-i18n-request";
import { getDb } from "@/db/client";
import { refuseRateLimit } from "@/test/fake-rate-limit";
import { EMPTY_DB } from "@/test/sentinel-db";

vi.mock("@/features/groups/group-list", () => ({ readBoatList: vi.fn(async () => null) }));

const { readBoatList } = await import("@/features/groups/group-list");
const { GET } = await import("./route");

const download = (token: string) =>
  GET(new Request(`https://dive.day/boat-list/${token}/csv`), {
    params: Promise.resolve({ token }),
  });

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
  vi.mocked(readBoatList).mockClear();
});

describe("GET /boat-list/[token]/csv", () => {
  it("answers an uncached 404 for a link that opens no list", async () => {
    const response = await download("expired");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(readBoatList).toHaveBeenCalledExactlyOnceWith(EMPTY_DB, "expired");
  });

  it("answers 429 over the limit before the link is looked up", async () => {
    refuseRateLimit();
    expect((await download("any")).status).toBe(429);
    expect(readBoatList).not.toHaveBeenCalled();
  });
});
