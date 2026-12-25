// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import "@/test/client-navigation";
import { staffTranslator } from "@/i18n/staff-messages";
import { aDeckPayload, aDeckView, type DeckRollCallAction } from "@/test/deck-view";
import { loadLiveDeckWords } from "@/test/live-deck-words";
import { DeckRollCall } from "./DeckRollCall";
import { diver, renderList } from "./diver-roll-call.test-support";

const staff = staffTranslator("en-US");

beforeAll(loadLiveDeckWords);
afterEach(cleanup);

function mixedRoster(held = false) {
  return [
    diver({
      bookingId: "intro",
      fullName: "Intro Student",
      identityWithheld: held,
      trainingDive: { courseTitle: "Intro", instructorAboard: true, intro: true },
    }),
    diver({
      bookingId: "entry",
      fullName: "Entry Student",
      trainingDive: { courseTitle: "Open Water", instructorAboard: true, intro: false },
    }),
  ];
}

function renderDeck(divers = mixedRoster()) {
  const rollCall = vi.fn<DeckRollCallAction>();
  const view = aDeckView({ divers, rollCall, crewRollCall: rollCall });
  render(
    DeckRollCall({
      view,
      payload: aDeckPayload(view),
      checkpoint: "Before departure",
      status: <p>Existing safety notice</p>,
      details: null,
      buddiesEnabled: true,
    }),
  );
  return { t: view.rollCall.divers.t, rollCall };
}

it("shows the complete roster's mixed-training advisory before routine recording, without opening Details", () => {
  const context = renderDeck();
  const warning = screen.getByText(context.t("manifest.mixedTrainingDepthWarning"));
  expect(warning).toBeVisible();
  expect(warning.closest("details")).toBeNull();
  expect(
    warning.compareDocumentPosition(
      screen.getByRole("button", { name: staff("manifest.deck.start") }),
    ) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.getByText("Existing safety notice")).toBeVisible();
  expect(context.rollCall).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
  fireEvent.click(screen.getByRole("button", { name: "Intro Student" }));
  fireEvent.click(screen.getByRole("button", { name: context.t("manifest.deck.exception") }));
  expect(screen.getAllByText(context.t("manifest.mixedTrainingDepthWarning"))).toHaveLength(1);
  expect(warning).toBeVisible();
  expect(context.rollCall).not.toHaveBeenCalled();
});

it("does not infer a mixed-training warning from a held identity", () => {
  const context = renderDeck(mixedRoster(true));
  expect(screen.queryByText(context.t("manifest.mixedTrainingDepthWarning"))).toBeNull();
});

it("does not warn when the roster contains only the same training kind", () => {
  const roster = mixedRoster();
  roster[0].trainingDive = { courseTitle: "Open Water", instructorAboard: true, intro: false };
  const context = renderDeck(roster);
  expect(screen.queryByText(context.t("manifest.mixedTrainingDepthWarning"))).toBeNull();
});

it("prints the full-roster advisory", () => {
  renderList({ divers: mixedRoster(), checkpoint: "departure" });
  expect(screen.getByText(/If intro participants dive with other students/)).toBeVisible();
});
