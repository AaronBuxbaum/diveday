// @vitest-environment node
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { personRoles } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { redirectedTo, SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";

/**
 * The preview's links are built from the configured origin and never from the request: a
 * Host-header origin is how a link gets pointed at someone else's server.
 */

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
    captainId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
    await signInAsPerson(captainId, { claims: { roles: ["owner"] } });
  });

  it("links to DiveDay's own address, never the one the request claims", async () => {
    expect((await preview()).status).toBe(200);
    expect(vi.mocked(previewWeeklyDigest).mock.calls.at(0)?.[1]).toMatchObject({
      origin: "https://www.dive.day",
    });
  });

  it("is a 404 under another shop's slug", async () => {
    expect((await preview("rival-reef")).status).toBe(404);
    expect(previewWeeklyDigest).not.toHaveBeenCalled();
  });

  it("sends a staffer whose roles were taken away to sign in, whatever the session says", async () => {
    await ctx.db.delete(personRoles).where(eq(personRoles.personId, captainId));

    expect(await redirectedTo(() => preview())).toBe("/sign-in?session=ended");
    expect(previewWeeklyDigest).not.toHaveBeenCalled();
  });
});
