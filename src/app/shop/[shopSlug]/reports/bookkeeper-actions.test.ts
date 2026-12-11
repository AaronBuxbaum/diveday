import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { canPersonExportShopData } from "@/db/export";
import { activityEventsAllAudiences, peopleWithRemoved, shops } from "@/db/schema";
import {
  consumeBookkeeperConfirmation,
  issueBookkeeperConfirmation,
  readBookkeeper,
  setBookkeeper,
} from "@/features/money/bookkeeper/store";
import type { Notification } from "@/lib/messages/notifications";
import { rateLimitKey } from "@/lib/platform/rate-limit";
import { fileScopedShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

/**
 * **Who may send the shop's month out to a bookkeeper** (ADR 20261016-bookkeeper-month-end-email).
 * The address schedules diver names,
 * crew names and money to leave the shop every month, so the save takes the
 * export gate (owner or manager, live roles) and the export step-up before it
 * writes anything; a new address gets a confirm link and no files (security
 * review B1); every set, change and removal is logged and emailed to every
 * owner (F1).
 */

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: vi.fn(),
}));
vi.mock("@/features/accounts/step-up", () => ({
  hasRequiredStepUp: vi.fn(async () => true),
}));
vi.mock("@/features/accounts/security-step-up", () => ({
  stepUpChallengeUrl: vi.fn(() => "/step-up"),
}));
const sent = vi.hoisted(() => ({ list: [] as Notification[] }));
vi.mock("@/db/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/messages/notifications")>();
  return {
    ...actual,
    sendNotification: vi.fn(async (_db: unknown, notification: Notification) => {
      sent.list.push(notification);
      return { status: "sent", providerMessageId: "msg" };
    }),
  };
});
const limited = vi.hoisted(() => ({ keys: [] as string[], allow: true }));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/rate-limit")>();
  return {
    ...actual,
    checkRateLimit: async (key: string) => {
      limited.keys.push(key);
      return { allowed: limited.allow, retryAfterMs: 0 };
    },
  };
});
vi.mock("@/lib/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications")>();
  return { ...actual, publicAppUrl: () => "https://diveday.example" };
});

const { requireStaffSession } = await import("@/features/accounts/session");
const { getDb } = await import("@/db/client");
const { hasRequiredStepUp } = await import("@/features/accounts/step-up");
const { saveBookkeeperAction } = await import("./bookkeeper-actions");

const idle = { status: "idle" } as const;

async function asOwner({ demo = false } = {}) {
  const { db } = ctx;
  sent.list = [];
  limited.keys = [];
  limited.allow = true;
  await db.update(shops).set({ isDemo: demo }).where(eq(shops.id, ctx.shop.id));
  const [shop] = await db.select().from(shops).where(eq(shops.id, ctx.shop.id));
  if (!shop) throw new Error("shop missing");
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(getDb).mockResolvedValue(db);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({
      shopId: shop.id,
      shopSlug: shop.slug,
      personId,
      roles: ["owner"],
      name: "Dana Reyes",
    }),
  );
  return { db, shop, personId };
}

function form(email: string) {
  const data = new FormData();
  data.set("email", email);
  return data;
}

const kinds = () => sent.list.map((n) => n.kind);

async function activityCodes(db: typeof ctx.db, shopId: string) {
  const rows = await db
    .select({ code: activityEventsAllAudiences.code })
    .from(activityEventsAllAudiences)
    .where(eq(activityEventsAllAudiences.shopId, shopId));
  return rows.map((row) => row.code).filter((code) => code.startsWith("bookkeeper_"));
}

describe("saveBookkeeperAction", () => {
  it("refuses a captain at the export gate before any write", async () => {
    const { db, shop } = await asOwner();
    const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    vi.mocked(requireStaffSession).mockResolvedValue(
      staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: captain, roles: ["captain"] }),
    );
    await expect(saveBookkeeperAction(idle, form("books@ledger.example"))).rejects.toThrow(
      "notice=reports-not-authorized",
    );
    expect(await readBookkeeper(db, shop.id)).toBeNull();
  });

  it("sends a staffer without a fresh step-up to the challenge, and writes nothing", async () => {
    const { db, shop } = await asOwner();
    vi.mocked(hasRequiredStepUp).mockResolvedValueOnce(false);
    await expect(saveBookkeeperAction(idle, form("books@ledger.example"))).rejects.toThrow(
      "REDIRECT:/step-up",
    );
    expect(await readBookkeeper(db, shop.id)).toBeNull();
    expect(sent.list).toEqual([]);
  });

  it("refuses what is not an address, and writes and sends nothing", async () => {
    const { db, shop } = await asOwner();
    await expect(saveBookkeeperAction(idle, form("not an address"))).resolves.toEqual({
      status: "invalid",
    });
    expect(await readBookkeeper(db, shop.id)).toBeNull();
    expect(sent.list).toEqual([]);
  });

  it("saves a new address unconfirmed, sends it a confirm link with no files, logs it and tells the owners", async () => {
    const { db, shop } = await asOwner();
    await expect(saveBookkeeperAction(idle, form("  Books@Ledger.example "))).resolves.toEqual({
      status: "confirmation-sent",
    });
    expect(await readBookkeeper(db, shop.id)).toMatchObject({
      email: "Books@ledger.example",
      confirmedAt: null,
    });
    const link = sent.list.find((n) => n.kind === "bookkeeper_confirmation");
    expect(link).toMatchObject({ to: "Books@ledger.example" });
    expect(link && "attachments" in link).toBe(false);
    expect(kinds()).not.toContain("bookkeeper_month_end");
    expect(sent.list.filter((n) => n.kind === "bookkeeper_notice")[0]).toMatchObject({
      event: "set",
      email: "Books@ledger.example",
      actorName: "Dana Reyes",
    });
    expect(limited.keys).toContain(rateLimitKey("bookkeeper-confirmation", "shop", shop.id));
    expect(await activityCodes(db, shop.id)).toEqual(["bookkeeper_email_set"]);
  });

  it("logs and tells the owners about a change and a removal", async () => {
    const { db, shop } = await asOwner();
    await saveBookkeeperAction(idle, form("books@ledger.example"));
    await saveBookkeeperAction(idle, form("new@ledger.example"));
    await expect(saveBookkeeperAction(idle, form(""))).resolves.toEqual({
      status: "cleared",
    });
    expect(await readBookkeeper(db, shop.id)).toBeNull();
    expect(sent.list.flatMap((n) => (n.kind === "bookkeeper_notice" ? [n.event] : []))).toEqual([
      "set",
      "changed",
      "cleared",
    ]);
    expect(await activityCodes(db, shop.id)).toEqual(
      expect.arrayContaining([
        "bookkeeper_email_set",
        "bookkeeper_email_changed",
        "bookkeeper_email_cleared",
      ]),
    );
  });

  // Second-pass F1: a manager set and confirmed the address, then lost access,
  // which held the files; someone else saving it again restarts them, so it is
  // a line in Records and an email to the owners, never silent.
  it("logs and tells the owners when someone re-arms an address whose setter lapsed", async () => {
    const { db, shop, personId } = await asOwner();
    const [gone] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Former Manager", email: "former@shop.example" })
      .returning();
    if (!gone) throw new Error("person insert failed");
    const at = new Date("2026-10-01T15:00:00Z");
    const email = "books@ledger.example";
    await setBookkeeper(db, {
      shopId: shop.id,
      timeZone: shop.timezone,
      email,
      personId: gone.id,
      now: at,
    });
    const issued = await issueBookkeeperConfirmation(db, { shopId: shop.id, email, now: at });
    await consumeBookkeeperConfirmation(db, { token: issued?.token ?? "", now: at, origin: null });
    expect(await canPersonExportShopData(db, shop.id, gone.id)).toBe(false);

    await expect(saveBookkeeperAction(idle, form(email))).resolves.toEqual({
      status: "saved",
    });
    expect(await readBookkeeper(db, shop.id)).toMatchObject({ setByPersonId: personId });
    expect(await activityCodes(db, shop.id)).toEqual(["bookkeeper_email_vouched"]);
    expect(sent.list.filter((n) => n.kind === "bookkeeper_notice")).toEqual([
      expect.objectContaining({ event: "vouched", email, actorName: "Dana Reyes" }),
    ]);
    expect(kinds()).not.toContain("bookkeeper_confirmation");

    // The same person saving it again is not news.
    sent.list = [];
    await saveBookkeeperAction(idle, form(email));
    expect(sent.list).toEqual([]);
    expect(await activityCodes(db, shop.id)).toEqual(["bookkeeper_email_vouched"]);
  });

  it("says the link could not go when the rate limit refuses it, and the address stays unconfirmed", async () => {
    const { db, shop } = await asOwner();
    limited.allow = false;
    await expect(saveBookkeeperAction(idle, form("books@ledger.example"))).resolves.toEqual({
      status: "confirmation-not-sent",
    });
    expect(kinds()).not.toContain("bookkeeper_confirmation");
    expect((await readBookkeeper(db, shop.id))?.confirmedAt).toBeNull();
  });

  it("sends no link and no owner email from a demo shop", async () => {
    await asOwner({ demo: true });
    await expect(saveBookkeeperAction(idle, form("books@ledger.example"))).resolves.toEqual({
      status: "saved",
    });
    expect(sent.list).toEqual([]);
  });
});
