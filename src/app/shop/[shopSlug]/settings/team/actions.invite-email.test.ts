import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shops } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";

/**
 * The invite email names the hire's roles in the language the rest of it is written in,
 * the shop's own, never the English codes' labels.
 */

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: vi.fn((task: () => Promise<void>) => task()) };
});
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ host: "app.example.com" })),
}));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/lib/accounts/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/rate-limit")>();
  return { ...actual, checkRateLimit: vi.fn() };
});
vi.mock("@/db/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/messages/notifications")>();
  return { ...actual, sendNotification: vi.fn(async () => ({ status: "sent" })) };
});

const { getDb } = await import("@/db/client");
const { auth } = await import("@/lib/accounts/auth");
const { checkRateLimit } = await import("@/lib/platform/rate-limit");
const { sendNotification } = await import("@/db/messages/notifications");
const { inviteStaffAction } = await import("./actions");

const ctx = fileScopedShopContext();

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockResolvedValue(ctx.db);
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, retryAfterMs: 0 });
  const owner = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(auth).mockResolvedValue(
    staffSession({ shopId: ctx.shop.id, shopSlug: ctx.shop.slug, personId: owner }) as never,
  );
});

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

async function invitedRoleLabels(): Promise<unknown> {
  await redirectedTo(() =>
    inviteStaffAction(
      form({
        fullName: "Nueva Mano",
        email: "nueva.mano@example.com",
        role_divemaster: "on",
        role_crew: "on",
      }),
    ),
  );
  await vi.waitFor(() => expect(sendNotification).toHaveBeenCalled());
  const [, payload] = vi.mocked(sendNotification).mock.calls.at(-1) ?? [];
  return (payload as { roleLabels?: unknown } | undefined)?.roleLabels;
}

describe("the staff invite email", () => {
  it("names the roles in Spanish for a Spanish shop", async () => {
    await ctx.db.update(shops).set({ defaultLocale: "es-ES" }).where(eq(shops.id, ctx.shop.id));
    const labels = await invitedRoleLabels();
    expect(labels).toEqual(["Divemaster", "Tripulación"]);
  });

  it("names them in English for an English shop", async () => {
    await ctx.db.update(shops).set({ defaultLocale: "en-US" }).where(eq(shops.id, ctx.shop.id));
    expect(await invitedRoleLabels()).toEqual(["Divemaster", "Crew"]);
  });
});
