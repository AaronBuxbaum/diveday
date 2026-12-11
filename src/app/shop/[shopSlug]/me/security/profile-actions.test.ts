import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAccountSecurityPage } from "@/db/accounts/account-security";
import { peopleWithRemoved } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { seededStaffPersonId, staffSession } from "@/test/staff-session";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => nextHeadersStub());
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: vi.fn(),
}));
const { requireStaffSession } = await import("@/features/accounts/session");
const { getDb } = await import("@/db/client");
const { saveStaffProfileAction } = await import("./staff-profile-actions");
const { saveCrewPublicConsentAction } = await import("./profile-actions");
const ctx = fileScopedShopContext();

// The seeded demo crew already carry public profiles; these cases start from none.
beforeEach(async () => {
  await ctx.db
    .update(peopleWithRemoved)
    .set({ publicStaffProfileEnabled: false, publicStaffProfile: null })
    .where(eq(peopleWithRemoved.shopId, ctx.shop.id));
});

async function captain() {
  const { db, shop } = ctx;
  const personId = await seededStaffPersonId(db, shop.id, "sal@demo.invalid");
  vi.mocked(getDb).mockResolvedValue(db);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({ shopId: shop.id, shopSlug: shop.slug, personId, roles: ["captain"] }),
  );
  return personId;
}
function form(personId: string, consent = true) {
  const data = new FormData();
  data.set("personId", personId);
  data.set("publicName", "Sal Public");
  if (consent) data.set("consented", "on");
  return data;
}

describe("account public profile", () => {
  it("lets ordinary staff save and withdraw their own consent at Account settings", async () => {
    const id = await captain();
    await expect(saveCrewPublicConsentAction(form(id))).rejects.toThrow(
      `/me/security?notice=crew-consent-saved`,
    );
    let [person] = await ctx.db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, id));
    expect(person?.crewPublicName).toBe("Sal Public");
    expect(person?.crewPublicConsentAt).not.toBeNull();
    await expect(saveCrewPublicConsentAction(form(id, false))).rejects.toThrow(
      `/me/security?notice=crew-consent-withdrawn`,
    );
    [person] = await ctx.db.select().from(peopleWithRemoved).where(eq(peopleWithRemoved.id, id));
    expect(person?.crewPublicConsentAt).toBeNull();
  });
  it("refuses posting another person's consent", async () => {
    await captain();
    const other = await seededStaffPersonId(ctx.db, ctx.shop.id, "dana@demo.invalid");
    const [before] = await ctx.db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, other));
    await expect(saveCrewPublicConsentAction(form(other))).rejects.toThrow(
      `/me/security?notice=invalid`,
    );
    const [after] = await ctx.db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, other));
    expect(after?.crewPublicConsentAt).toEqual(before?.crewPublicConsentAt);
    expect(after?.crewPublicName).toEqual(before?.crewPublicName);
  });
  it("does not read an account profile through another shop", async () => {
    const id = await captain();
    expect(
      await getAccountSecurityPage(ctx.db, id, "11111111-1111-4111-8111-111111111111"),
    ).toBeNull();
  });
});

function profileForm(personId: string, enabled = true) {
  const data = new FormData();
  data.set("personId", personId);
  if (enabled) data.set("profileEnabled", "on");
  data.set("profileFirstName", "Sal");
  data.set("profileRole", "Captain");
  data.set("profileLanguages", "English");
  data.set("profileDescription", "I like the early reef.");
  return data;
}
describe("self-authored staff introductions", () => {
  it("allows an ordinary staff member to publish and withdraw a separate profile", async () => {
    const id = await captain();
    await expect(saveStaffProfileAction(profileForm(id))).rejects.toThrow("staff-profile-saved");
    let [person] = await ctx.db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, id));
    expect(person?.publicStaffProfileEnabled).toBe(true);
    expect(person?.publicStaffProfile?.description).toBe("I like the early reef.");
    expect(person?.crewPublicConsentAt).toBeNull();
    await expect(saveStaffProfileAction(profileForm(id, false))).rejects.toThrow(
      "staff-profile-withdrawn",
    );
    [person] = await ctx.db.select().from(peopleWithRemoved).where(eq(peopleWithRemoved.id, id));
    expect(person?.publicStaffProfileEnabled).toBe(false);
    expect(person?.publicStaffProfile).toBeNull();
  });
  it("refuses another person's edit and ignores arbitrary photo URLs", async () => {
    const id = await captain();
    const other = await seededStaffPersonId(ctx.db, ctx.shop.id, "dana@demo.invalid");
    await expect(saveStaffProfileAction(profileForm(other))).rejects.toThrow("notice=invalid");
    const data = profileForm(id);
    data.set("photoUrls", "https://other.invalid/private.jpg");
    await expect(saveStaffProfileAction(data)).rejects.toThrow("staff-profile-saved");
    const [person] = await ctx.db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, id));
    expect(person?.publicStaffProfile?.photoUrls).toEqual([]);
  });
});
