// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { getDb } from "@/db/client";
import "@/test/harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { elementsOf } from "@/test/server-tree";
import { SafetyRecordPanel, SafetyRecordSection } from "./SafetyRecord";
import { ShopfrontCounts } from "./ShopfrontCounts";

vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));

afterEach(cleanup);
beforeEach(() => {
  vi.mocked(getDb).mockRejectedValue(new Error("READ"));
});

const record = {
  startsOn: "2026-03-03",
  endsOn: "2026-11-18",
  departures: 40,
  boardings: 1204,
  rollCallsCompleted: 38,
  readinessCompleted: 31,
};

describe("SafetyRecordPanel", () => {
  it("names its four counts and the days they cover, and claims nothing else", () => {
    render(<SafetyRecordPanel record={record} locale="en-US" t={diverTranslator("en-US")} />);
    const panel = screen.getByRole("region", { name: "Our departure record" });
    expect(within(panel).getByText(/Mar 3.*Nov 18, 2026/)).toBeInTheDocument();
    expect(within(panel).getByText("Departures run").nextSibling).toHaveTextContent("40");
    expect(within(panel).getByText("Boardings").nextSibling).toHaveTextContent("1,204");
    expect(
      within(panel).getByText("Departures with every head count closed").nextSibling,
    ).toHaveTextContent("38");
    expect(
      within(panel).getByText("Departures with every diver cleared to board").nextSibling,
    ).toHaveTextContent("31");
  });

  it("shows one departure as one, with no minimum, and a real zero as zero", () => {
    render(
      <SafetyRecordPanel
        record={{
          ...record,
          departures: 1,
          boardings: 6,
          rollCallsCompleted: 0,
          readinessCompleted: 1,
        }}
        locale="en-US"
        t={diverTranslator("en-US")}
      />,
    );
    expect(screen.getByText("Departure run").nextSibling).toHaveTextContent("1");
    expect(
      screen.getByText("Departures with every head count closed").nextSibling,
    ).toHaveTextContent("0");
  });

  it("speaks Spanish with the same numbers", () => {
    render(<SafetyRecordPanel record={record} locale="es-ES" t={diverTranslator("es-ES")} />);
    expect(screen.getByText("Salidas realizadas").nextSibling).toHaveTextContent("40");
    expect(screen.getByText("Salidas con todos los pases de lista cerrados")).toBeInTheDocument();
  });
});

describe("SafetyRecordSection", () => {
  it("draws nothing while the owner has it off, and reads nothing", async () => {
    const shop = { id: "no-such-shop", timezone: "UTC", safetyRecordEnabled: false };
    expect(
      await SafetyRecordSection({ shop, locale: "en-US", t: diverTranslator("en-US") }),
    ).toBeNull();
  });

  it("is switched by the shop's own column, and drawn among the shopfront counts", async () => {
    const shop = {
      id: "shop-1",
      name: "Blue Mantis Divers",
      timezone: "UTC",
      seasonStartMonth: 1,
      seasonStartDay: 1,
      publicYearEnabled: false,
      safetyRecordEnabled: true,
    };
    const t = diverTranslator("en-US");
    await expect(SafetyRecordSection({ shop, locale: "en-US", t })).rejects.toThrow("READ");
    const counts = ShopfrontCounts({ shop, locale: "en-US", t });
    expect(elementsOf(counts, SafetyRecordSection).map((section) => section.props.shop)).toEqual([
      shop,
    ]);
  });
});
