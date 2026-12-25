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
import { TripPacket } from "../trips/[id]/_components/packet/TripPacket";
import { SheetDocument } from "./_components/SheetDocument";
import { ShopDayPrintPageBody } from "./page-body";

vi.mock("@/features/day/today", () => ({
  getDayPrintPage: vi.fn(),
  tomorrowNoon: () => new Date("2026-12-24T17:00:00Z"),
}));
vi.mock("./_components/SheetDocument", () => ({
  SheetDocument: vi.fn(({ children }: { children: React.ReactNode }) => children),
}));
vi.mock("../trips/[id]/_components/packet/TripPacket", () => ({
  PACKET_READY_SELECTOR: "",
  PacketReady: () => null,
  PacketSheet: ({ children }: { children: React.ReactNode }) => children,
  TripPacket: vi.fn(async () => null),
}));

afterEach(() => {
  cleanup();
  signOutAtFakeGate();
});

const t = staffTranslator("en-US");

type DayPage = Awaited<ReturnType<typeof getDayPrintPage>>;

async function renderDay(loadOut: DayPage["loadOut"], departures: DayPage["departures"] = []) {
  vi.mocked(getDayPrintPage).mockResolvedValue({ departures, loadOut });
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

describe("ShopDayPrintPageBody and medical alerts", () => {
  it("hands no boat's packet the alerts' words, and shows its sheets on the screen", async () => {
    const startsAt = new Date("2026-12-24T14:00:00Z");
    await renderDay(null, [
      { id: "boat-1", title: "Morning reef", startsAt },
      { id: "boat-2", title: "Night dive", startsAt },
    ]);
    const handed = vi.mocked(TripPacket).mock.calls.map(([props]) => props);
    expect(handed.map((props) => props.tripId)).toEqual(["boat-1", "boat-2"]);
    for (const props of handed) expect(props).not.toHaveProperty("printedMedicalAlerts");
    expect(vi.mocked(SheetDocument).mock.lastCall?.[0].printOnly).toBeUndefined();
  });
});
