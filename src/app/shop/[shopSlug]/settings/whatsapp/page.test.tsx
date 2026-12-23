import { afterEach, describe, expect, it, vi } from "vitest";
import { SectionCard } from "@/components/ui/card";
import type { AppDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { STAFF_MESSAGES } from "@/i18n/staff-messages";
import { fileScopedShopContext } from "@/test/db";
import { findElements } from "@/test/jsx-inspect";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

// Same mocking shape as ../team/page.test.tsx: the page is invoked directly, outside Next's request
// scope, so the db handle, better-auth and request headers are stubbed and nothing else.

import { mustExist } from "@/lib/platform/must-exist";
import { signInAsPerson } from "@/test/harness";
import WhatsAppSettingsPage from "./page";

const STATUS = STAFF_MESSAGES["en-US"].whatsapp.status;

afterEach(() => {
  vi.unstubAllEnvs();
});

async function renderWhatsApp() {
  const db: AppDb = ctx.db;
  const shop = await getShopBySlug(db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(personId, { claims: { roles: ["owner", "manager"] } });
  return WhatsAppSettingsPage({
    params: Promise.resolve({ shopSlug: "blue-mantis" }),
    searchParams: Promise.resolve({}),
  });
}

type CardProps = { title?: unknown; description?: unknown; children?: unknown };

async function statusCard() {
  const [card] = findElements<CardProps>(await renderWhatsApp(), SectionCard);
  expect(card?.props.title).toBe(STATUS.notConnectedHeading);
  return mustExist(card, "the status card");
}

/** **The status sentence sits where every card's sentence sits**. */
describe("the WhatsApp status card with no number connected", () => {
  it("states availability without offering a disabled connection action", async () => {
    vi.stubEnv("META_APP_ID", "");
    const card = await statusCard();
    expect(card.props.description).toBe(STATUS.unavailableDescription);
    const body = [card.props.children].flat(Number.POSITIVE_INFINITY).filter(Boolean);
    expect(body).toEqual([]);
  });

  it("says reminders go out as SMS in the description, with nothing under it, once connecting is open", async () => {
    vi.stubEnv("META_APP_ID", "app");
    vi.stubEnv("META_APP_SECRET", "secret");
    vi.stubEnv("META_WHATSAPP_SIGNUP_CONFIG_ID", "config");
    const card = await statusCard();
    expect(card.props.description).toBe(STATUS.notConnectedDescription);
    expect([card.props.children].flat(Number.POSITIVE_INFINITY).filter(Boolean)).toEqual([]);
  });
});
