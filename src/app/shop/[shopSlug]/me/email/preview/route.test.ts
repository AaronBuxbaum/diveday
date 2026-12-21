// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { signInAtFakeGate } from "@/test/fake-session";
import "@/test/harness";
import { EMPTY_DB } from "@/test/sentinel-db";

/**
 * The preview's links are built from the configured origin and never from the request: a
 * Host-header origin is how a link gets pointed at someone else's server.
 */

vi.mock("@/lib/messages/notifications/app-url", () => ({ publicAppUrl: vi.fn(() => null) }));
vi.mock("@/features/reports/weekly-digest", () => ({ previewWeeklyDigest: vi.fn() }));

const { previewWeeklyDigest } = await import("@/features/reports/weekly-digest");
const { GET } = await import("./route");

describe("the Monday email preview", () => {
  it("refuses rather than linking to the request's own host when no origin is configured", async () => {
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    signInAtFakeGate("captain", {
      personId: "p",
      shop: { id: "s", slug: "reef-life", name: "Reef Life", defaultLocale: "en-US" },
    });

    const response = await GET(
      new Request("https://attacker.example/shop/reef-life/me/email/preview"),
      { params: Promise.resolve({ shopSlug: "reef-life" }) },
    );

    expect(response.status).toBe(503);
    expect(previewWeeklyDigest).not.toHaveBeenCalled();
  });
});
