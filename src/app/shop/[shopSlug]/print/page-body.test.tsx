// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDayPrintPage } from "@/features/day/today";
import { staffTranslator } from "@/i18n/staff-messages";
import { ShopDayPrintPageBody } from "./page-body";

vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("@/i18n/request", () => ({ requestLocale: async () => "en-US" }));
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

afterEach(cleanup);

const t = staffTranslator("en-US");

async function renderDay(loadOut: Awaited<ReturnType<typeof getDayPrintPage>>["loadOut"]) {
  vi.mocked(getDayPrintPage).mockResolvedValue({ departures: [], loadOut });
  const props = {
    surface: {
      db: {},
      shop: { slug: "blue-mantis", name: "Blue Mantis", timezone: "America/New_York" },
      session: { user: { name: "Sam" } },
    },
    params: { shopSlug: "blue-mantis" },
    searchParams: {},
    // cast-ok: a page reads only these few fields of its surface
  } as never;
  render(await ShopDayPrintPageBody(props));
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
