// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { carriedPreparationForDiver } from "@/features/boarding/ready";
import { diverTranslator } from "@/i18n/messages";
import { aHeldReadyPage, aLiveReadyPage, aReleasedReadyPage } from "@/test/ready-page";
import { EMPTY_DB } from "@/test/sentinel-db";
import { CarriedPreparation } from "./CarriedPreparation";

vi.mock("@/features/boarding/ready", () => ({ carriedPreparationForDiver: vi.fn() }));

const t = diverTranslator("en-US");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CarriedPreparation", () => {
  it.each([
    ["live", aLiveReadyPage({ departureCancelled: true })],
    ["released", aReleasedReadyPage({ departureCancelled: true })],
  ])("names what the shop kept for a %s seat's diver", async (_kind, data) => {
    vi.mocked(carriedPreparationForDiver).mockResolvedValue(["waiver"]);
    render(await CarriedPreparation({ db: EMPTY_DB, data, t }));
    expect(screen.getByText(t("ready.carriedWaiver"))).toBeTruthy();
    expect(carriedPreparationForDiver).toHaveBeenCalledWith(EMPTY_DB, {
      shopId: "shop-1",
      personId: "person-1",
      hasRentalFit: false,
    });
  });

  it.each([
    ["held", aHeldReadyPage({ departureCancelled: true })],
    ["held and released", aReleasedReadyPage({ departureCancelled: true, diver: null })],
  ])("reads nothing off the matched record for a %s seat", async (_kind, data) => {
    expect(await CarriedPreparation({ db: EMPTY_DB, data, t })).toBeNull();
    expect(carriedPreparationForDiver).not.toHaveBeenCalled();
  });
});
