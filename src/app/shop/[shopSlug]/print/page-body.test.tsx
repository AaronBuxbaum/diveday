// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-i18n-request";
import "@/test/fake-next-server";
import { shopClock } from "@/features/day/shop-clock";
import { getDayPrintPage } from "@/features/day/today";
import { staffTranslator } from "@/i18n/staff-messages";
import { signInAtFakeGate, signOutAtFakeGate } from "@/test/fake-session";
import { EMPTY_DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import { ShopDayPrintPageBody } from "./page-body";

vi.mock("@/features/day/today", () => ({
  getDayPrintPage: vi.fn(),
  tomorrowNoon: () => new Date("2026-12-24T17:00:00Z"),
}));
vi.mock("./_components/SheetDocument", () => ({
  SheetDocument: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../trips/[id]/_components/packet/TripPacket", () => ({
  PACKET_READY_SELECTOR: "",
  PacketReady: () => null,
  PacketSheet: ({ children }: { children: React.ReactNode }) => children,
  TripPacket: () => null,
}));

afterEach(() => {
  cleanup();
  signOutAtFakeGate();
});

const t = staffTranslator("en-US");

async function renderDay(loadOut: Awaited<ReturnType<typeof getDayPrintPage>>["loadOut"]) {
  vi.mocked(getDayPrintPage).mockResolvedValue({ departures: [], loadOut });
  const shop = aShop();
  const session = signInAtFakeGate("owner");
  render(
    await ShopDayPrintPageBody({
      surface: { db: EMPTY_DB, shop, session, clock: shopClock(shop) },
      params: { shopSlug: shop.slug },
      searchParams: {},
    }),
  );
}

describe("ShopDayPrintPageBody load-out", () => {
  it("says on paper that the load-out couldn't be loaded", async () => {
    await renderDay("unread");
    expect(screen.getByText(t("closeout.loadOut.unread"))).toBeTruthy();
  });

  it("says nothing about a load-out on an empty day", async () => {
    await renderDay(null);
    expect(screen.queryByText(t("closeout.loadOut.unread"))).toBeNull();
  });
});
