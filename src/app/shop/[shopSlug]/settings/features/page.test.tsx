import { describe, expect, it, vi } from "vitest";
import { SubmitButton } from "@/components/SubmitButton";
import type { AppDb } from "@/db/client";
import { claudeUsage } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import {
  setShopCrewScheduleEnabled,
  setShopDivingOptions,
  setShopFeature,
} from "@/db/shop-setup/shops.test-support";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import type { DiveDaySession } from "@/lib/accounts/auth";
import type { Role } from "@/lib/accounts/authz";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { findElements, hrefsIn, inputNamesIn } from "@/test/jsx-inspect";
import { nextHeadersStub } from "@/test/next-headers";

const ctx = fileScopedShopContext();

// Same mocking shape as ../SettingsPage.test.tsx: the page is invoked directly,
// outside Next's request scope, so only the db handle, better-auth and request
// headers are stubbed.
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/lib/accounts/auth", () => ({ auth: vi.fn<() => Promise<DiveDaySession | null>>() }));
vi.mock("next/headers", () => nextHeadersStub());

const { getDb } = await import("@/db/client");
const authModule = (await import("@/lib/accounts/auth")) as unknown as {
  auth: ReturnType<typeof vi.fn<() => Promise<DiveDaySession | null>>>;
};
const FeaturesPage = (await import("./page")).default;
const { darkWhileOnKey } = await import("./feature-rows");
const { ReplyNotesForm } = await import("./ReplyNotesForm");
const { ReplyNotesBox } = await import("./ReplyNotesBox");
const { REPLY_NOTES_DRAWN_FIELD, REPLY_NOTES_FIELD } = await import("./save-plan");

const SHOP_SLUG = "blue-mantis";

async function renderFeatures(
  role: Role,
  seed?: (db: AppDb, shopId: string) => Promise<void>,
  searchParams: { notice?: string } = {},
) {
  const db: AppDb = ctx.db;
  const shop = await getShopBySlug(db, SHOP_SLUG);
  if (!shop) throw new Error("demo shop missing");
  const member = (await listShopStaff(db, shop.id)).find((staff) => staff.roles.includes(role));
  if (!member) throw new Error(`the seed has no ${role}`);
  if (seed) await seed(db, shop.id);
  vi.mocked(getDb).mockResolvedValue(db);
  authModule.auth.mockResolvedValue({
    user: {
      personId: member.personId,
      shopId: shop.id,
      shopSlug: SHOP_SLUG,
      name: member.fullName,
      email: "staff@demo.invalid",
      roles: member.roles,
    },
  });
  return FeaturesPage({
    params: Promise.resolve({ shopSlug: SHOP_SLUG }),
    searchParams: Promise.resolve(searchParams),
  });
}

const rowsIn = (element: unknown) =>
  findElements<{ name: string; value: string }>(element, "input")
    .filter((input) => input.props.name === "rows")
    .map((input) => input.props.value);

describe("the Features page", () => {
  it("lists every switch, once each, grouped in page order", async () => {
    expect(rowsIn(await renderFeatures("owner"))).toEqual([
      "divingOptions",
      "buddyTeams",
      "hotelPickup",
      "publicConditions",
      "morningReport",
      "fieldGuide",
      "conservation",
      "publicStaffProfiles",
      "dateRequests",
      "privateCharters",
      "lastMinuteList",
      "promoCodes",
      "divePackages",
      "tips",
      "tax",
      "checkoutRecovery",
      "walletPasses",
      "buddyLinks",
      "selfRegistration",
      "waitlist",
      "pastDiverInvites",
      "partnerLinks",
      "embeds",
      "seatSoldAlerts",
      "reviews",
      "publicYear",
      "safetyRecord",
      "padiChecks",
      "courses",
      "computerDives",
      "sightings",
      "diverPhotos",
      "weekOutReminder",
      "helpRequests",
      "crewSchedule",
      "coursePulse",
      "workOrders",
      "lostFound",
      "claudeSuggestions",
      "recapAutoApprove",
    ]);
  });

  it("offers each switch under its row's own name, and the three diving modes together", async () => {
    const names = inputNamesIn(await renderFeatures("owner"));
    const switches = names.filter((name) => name.startsWith("feature:"));
    expect(switches).toEqual([
      "feature:buddyTeams",
      "feature:hotelPickup",
      "feature:publicConditions",
      "feature:morningReport",
      "feature:fieldGuide",
      "feature:conservation",
      "feature:publicStaffProfiles",
      "feature:dateRequests",
      "feature:privateCharters",
      "feature:lastMinuteList",
      "feature:promoCodes",
      "feature:divePackages",
      "feature:tips",
      "feature:tax",
      "feature:checkoutRecovery",
      "feature:walletPasses",
      "feature:buddyLinks",
      "feature:selfRegistration",
      "feature:waitlist",
      "feature:pastDiverInvites",
      "feature:partnerLinks",
      "feature:embeds",
      "feature:seatSoldAlerts",
      "feature:reviews",
      "feature:publicYear",
      "feature:safetyRecord",
      "feature:padiChecks",
      "feature:courses",
      "feature:computerDives",
      "feature:sightings",
      "feature:diverPhotos",
      "feature:weekOutReminder",
      "feature:helpRequests",
      "feature:crewSchedule",
      "feature:coursePulse",
      "feature:workOrders",
      "feature:lostFound",
      "feature:claudeSuggestions",
      "feature:recapAutoApprove",
    ]);
    for (const name of ["hasBoatDiving", "hasShoreDiving", "hasPoolDiving"]) {
      expect(names).toContain(name);
    }
  });

  it("is one form with one Save for every switch", async () => {
    const page = await renderFeatures("owner");
    expect(findElements(page, "form")).toHaveLength(1);
    expect(findElements(page, SubmitButton)).toHaveLength(1);
    // Every row the page drew is named, so the save knows which rows it may write.
    const [form] = findElements<{ children: unknown }>(page, "form");
    expect(rowsIn(form)).toHaveLength(40);
  });

  it("does not render at all for a divemaster", async () => {
    await expect(renderFeatures("divemaster")).rejects.toThrow(/NEXT_REDIRECT/);
  });

  it("links to a row's value settings only while its switch is on", async () => {
    const base = `/shop/${SHOP_SLUG}`;
    // The seeded demo plans its crew and runs boats.
    const on = hrefsIn(await renderFeatures("owner"));
    expect(on).toContain(`${base}/settings#crew-schedule`);
    expect(on).toContain(`${base}/boats`);

    const off = hrefsIn(
      await renderFeatures("owner", async (db, shopId) => {
        await setShopCrewScheduleEnabled(db, shopId, false);
        await setShopDivingOptions(db, shopId, {
          hasBoatDiving: false,
          hasShoreDiving: true,
          hasPoolDiving: false,
        });
      }),
    );
    expect(off).not.toContain(`${base}/settings#crew-schedule`);
    expect(off).not.toContain(`${base}/boats`);
  });

  it("says why AI suggestions stay hidden while their switch is on", async () => {
    // No ANTHROPIC_API_KEY in the unit run, so the assists are dark on this server.
    const lines = (page: unknown) =>
      findElements<{ children?: unknown }>(page, "p").map((p) => String(p.props.children));
    const on = await renderFeatures("owner", (db, shopId) =>
      setShopFeature(db, shopId, "claudeSuggestions", true).then(() => undefined),
    );
    expect(lines(on)).toContain(
      "AI isn’t connected on this server yet, so suggestions stay hidden even with this on.",
    );
    // Dark, the notes for AI would be a box nothing reads.
    expect(findElements(on, ReplyNotesForm)).toHaveLength(0);

    const off = await renderFeatures("owner", (db, shopId) =>
      setShopFeature(db, shopId, "claudeSuggestions", false).then(() => undefined),
    );
    expect(lines(off).join(" ")).not.toMatch(/stay hidden/);
  });
});

describe("the AI allowance", () => {
  const lit = () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-anthropic-key");
    vi.stubEnv("DIVEDAY_DISABLE_EXTERNAL_HTTP", "0");
  };
  const spent = (costMicroUsd: number) => async (db: AppDb, shopId: string) => {
    await setShopFeature(db, shopId, "claudeSuggestions", true);
    await db.insert(claudeUsage).values({
      shopId,
      feature: "inbox_draft",
      model: "claude-sonnet-5-5",
      outcome: "ok",
      costMicroUsd,
      createdAt: nowDate(),
    });
  };
  const lines = (page: unknown) =>
    findElements<{ children?: unknown }>(page, "p").map((p) => String(p.props.children));

  it("says what this month has spent of the cap", async () => {
    lit();
    try {
      const page = await renderFeatures("owner", spent(4_100_000));
      expect(lines(page)).toContain("This month: $4.10 of $15.00");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("names the shop's own day the suggestions come back once the month is spent", async () => {
    lit();
    try {
      const page = await renderFeatures("owner", spent(15_000_000));
      const text = lines(page).join(" ");
      expect(text).toMatch(/Suggestions come back on [A-Z][a-z]{2}\s1,\s\d{4}\./);
      expect(text).not.toMatch(/UTC/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the notes for AI", () => {
  it("sit under the AI switch while AI is lit, a demo shop included", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-anthropic-key");
    vi.stubEnv("DIVEDAY_DISABLE_EXTERNAL_HTTP", "0");
    try {
      const page = await renderFeatures("owner", (db, shopId) =>
        setShopFeature(db, shopId, "claudeSuggestions", true).then(() => undefined),
      );
      const [box] = findElements<Parameters<typeof ReplyNotesForm>[0]>(page, ReplyNotesForm);
      expect(box?.props.notes).toContain("The gate opens at 7:15.");
      expect(rowsIn(page).indexOf("claudeSuggestions")).toBeGreaterThan(-1);
      // Inside the page's one form, saved by its one Save.
      const [form] = findElements<{ children: unknown }>(page, "form");
      expect(findElements(form, ReplyNotesForm)).toHaveLength(1);
      expect(findElements(page, "form")).toHaveLength(1);
      expect(findElements(page, SubmitButton)).toHaveLength(1);
      // The box posts its text and the marker that tells the save it was drawn.
      const fields = box ? ReplyNotesForm(box.props) : null;
      expect(inputNamesIn(fields)).toContain(REPLY_NOTES_DRAWN_FIELD);
      expect(
        findElements<{ name: string }>(fields, ReplyNotesBox).map((area) => area.props.name),
      ).toEqual([REPLY_NOTES_FIELD]);
      expect(findElements(fields, "form")).toHaveLength(0);
      expect(findElements(fields, SubmitButton)).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the line under the AI switch", () => {
  it("names the reason the switch can't, and nothing when it may run or is off", () => {
    expect(darkWhileOnKey(null)).toBeNull();
    expect(darkWhileOnKey("shop_off")).toBeNull();
    expect(darkWhileOnKey("no_key")).toBe(
      "settings.main.features.claudeSuggestions.dark.noProvider",
    );
    expect(darkWhileOnKey("demo_over_cap")).toBe(
      "settings.main.features.claudeSuggestions.dark.demoOverCap",
    );
    expect(darkWhileOnKey("over_cap")).toBe(
      "settings.main.features.claudeSuggestions.dark.overCap",
    );
  });
});
