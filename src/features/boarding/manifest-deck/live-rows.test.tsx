// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  controls,
  savedCopy,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { withSavedEnvelope } from "@/test/saved-roll-call-evidence";
import { DeckCrewRows } from "./CrewRollCall";
import type { LiveRollCall } from "./controls";
import { DeckDiverRow } from "./DiverRollCall";
import { offlineTripView } from "./trip-view";

afterEach(cleanup);

const { t } = controls();
const aboard = t("shared.offlineManifest.single.markBoarded");
const crewAboard = t("manifest.crewMarkAboard");
const exceptions = () => document.querySelectorAll("[data-roll-call-exception]");

function draw(
  who: "diver" | "crew",
  live: LiveRollCall,
  { expired = false, mark }: { expired?: boolean; mark?: "boarded" | "not_boarded" } = {},
) {
  const copy = savedCopy();
  const [diver] = copy.snapshot.manifests[0].divers;
  if (mark)
    diver.rollCall = { state: mark, occurredAt: copy.snapshot.savedAt, recordedByName: "Lee" };
  const view = offlineTripView(withSavedEnvelope(copy), "departure");
  if (!view) throw new Error("the fixture carries the checkpoint");
  view.expired = expired;
  const ctx = { ...controls(), live };
  render(
    who === "crew" ? (
      <DeckCrewRows view={view} controls={ctx} />
    ) : (
      <ul>
        <DeckDiverRow diver={view.manifest.divers[0]} index={0} view={view} controls={ctx} />
      </ul>
    ),
  );
  return ctx;
}

describe.each([
  ["diver", aboard],
  ["crew", crewAboard],
] as const)("a live %s row", (who, tap) => {
  it("takes a tap and an exception on an open departure", () => {
    draw(who, { closed: false, people: {} });
    expect(screen.getByRole("button", { name: tap })).toBeEnabled();
    expect(exceptions()).toHaveLength(1);
  });

  it("takes neither on a closed departure", () => {
    draw(who, { closed: true, people: {} });
    expect(screen.queryByRole("button", { name: tap })).toBeNull();
    expect(exceptions()).toHaveLength(0);
  });

  it("takes neither once the copy has expired", () => {
    draw(who, { closed: false, people: {} }, { expired: true });
    expect(screen.queryByRole("button", { name: tap })).toBeNull();
    expect(exceptions()).toHaveLength(0);
  });
});

it("draws an awaiting diver on a closed departure as not yet called, never as held", () => {
  draw("diver", { closed: true, people: {} });
  expect(document.querySelector(".border-dashed")).toBeNull();
});

it("shows the page's own facts in place of the saved ones", () => {
  const saved = t("shared.offlineManifest.single.copyCaveatOffline", { when: "" });
  draw("diver", { closed: false, people: { "b-priya": { facts: <p>Live facts</p> } } });
  expect(screen.getByText("Live facts")).toBeInTheDocument();
  expect(screen.queryByText(saved)).toBeNull();
});

describe("a tap on a mark DiveDay holds", () => {
  const people = { "b-priya": { eventId: "server-1" } };

  it("takes an aboard back by name", () => {
    const ctx = draw("diver", { closed: false, people }, { mark: "boarded" });
    fireEvent.click(screen.getByRole("button", { name: t("manifest.boardedCheckAriaLabel") }));
    expect(ctx.record).toHaveBeenCalledWith(
      { bookingId: "b-priya" },
      { status: "cleared", retractsEventId: "server-1" },
      expect.objectContaining({ state: "boarded" }),
    );
  });

  it("records aboard over a not-aboard, never a bare undo", () => {
    const ctx = draw("diver", { closed: false, people }, { mark: "not_boarded" });
    fireEvent.click(screen.getByRole("button", { name: aboard }));
    expect(ctx.record).toHaveBeenCalledWith(
      { bookingId: "b-priya" },
      { status: "boarded" },
      expect.objectContaining({ state: "not_boarded" }),
    );
  });
});
