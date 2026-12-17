import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shops } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

/**
 * The invite email names the hire's roles in the language the rest of it is written in,
 * the shop's own, never the English codes' labels.
 */

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: vi.fn((task: () => Promise<void>) => task()) };
});
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ host: "app.example.com" })),
}));
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/rate-limit")>();
  return { ...actual, checkRateLimit: vi.fn() };
});
vi.mock("@/db/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/messages/notifications")>();
  return { ...actual, sendNotification: vi.fn(async () => ({ status: "sent" })) };
});

import { sendNotification } from "@/db/messages/notifications";
import { checkRateLimit } from "@/lib/platform/rate-limit";
import { signInAsPerson } from "@/test/harness";
import { inviteStaffAction } from "./actions";

const ctx = fileScopedShopContext();

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, retryAfterMs: 0 });
  const owner = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(owner);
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
