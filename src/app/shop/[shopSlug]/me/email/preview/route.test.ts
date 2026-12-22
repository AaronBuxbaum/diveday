// @vitest-environment node
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { personRoles } from "@/db/schema";
import { publicAppUrl } from "@/lib/messages/notifications/app-url";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { redirectedTo, SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";

/**
 * The preview's links are built from the configured origin and never from the request: a
 * Host-header origin is how a link gets pointed at someone else's server.
 */

vi.mock("@/lib/messages/notifications/app-url", () => ({ publicAppUrl: vi.fn(() => null) }));
vi.mock("@/features/reports/weekly-digest", () => ({ previewWeeklyDigest: vi.fn() }));

const { previewWeeklyDigest } = await import("@/features/reports/weekly-digest");
const { GET } = await import("./route");

const ctx = fileScopedShopContext();

function preview(shopSlug = ctx.shop.slug) {
  return GET(new Request(`https://attacker.example/shop/${shopSlug}/me/email/preview`), {
    params: Promise.resolve({ shopSlug }),
  });
}

describe("the Monday email preview", () => {
  let captainId: string;

  beforeEach(async () => {
    vi.mocked(previewWeeklyDigest).mockReset();
    vi.mocked(publicAppUrl).mockReturnValue(null);
    captainId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
    await signInAsPerson(captainId, { claims: { roles: ["owner"] } });
  });

  it("refuses rather than linking to the request's own host when no origin is configured", async () => {
    expect((await preview()).status).toBe(503);
    expect(previewWeeklyDigest).not.toHaveBeenCalled();
  });

  it("is a 404 under another shop's slug", async () => {
    vi.mocked(publicAppUrl).mockReturnValue("https://www.dive.day");

    expect((await preview("rival-reef")).status).toBe(404);
    expect(previewWeeklyDigest).not.toHaveBeenCalled();
  });

  it("sends a staffer whose roles were taken away to sign in, whatever the session says", async () => {
    vi.mocked(publicAppUrl).mockReturnValue("https://www.dive.day");
    await ctx.db.delete(personRoles).where(eq(personRoles.personId, captainId));

    expect(await redirectedTo(() => preview())).toBe("/sign-in?session=ended");
    expect(previewWeeklyDigest).not.toHaveBeenCalled();
  });
});
