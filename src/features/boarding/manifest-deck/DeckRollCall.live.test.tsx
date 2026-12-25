// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  controls,
  savedCopy,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { openPastTheHold } from "@/test/deck-hold";
import { withSavedEnvelope } from "@/test/saved-roll-call-evidence";
import type { OfflineTripControls } from "./controls";
import { DeckRollCall } from "./DeckRollCall";
import { offlineTripView } from "./trip-view";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const { t } = controls();
const PAGE = {
  checkpoint: <p>Live checkpoint</p>,
  status: null,
  homeNotice: <p>Live notice</p>,
  exit: null,
};

function view(edit: (copy: OfflineManifestEnvelope) => void = () => {}) {
  const copy = savedCopy();
  edit(copy);
  const found = offlineTripView(withSavedEnvelope(copy), "departure");
  if (!found) throw new Error("the fixture carries the checkpoint");
  return found;
}

const live = (closed = false): OfflineTripControls => ({
  ...controls(),
  live: { closed, people: {} },
});

function waiting(copy: OfflineManifestEnvelope) {
  copy.events.push({
    bookingId: "b-priya",
    status: "boarded",
    clientEventId: "mark-1",
    tripId: "trip-1",
    checkpoint: "departure",
    snapshotId: copy.snapshot.snapshotId,
    snapshotSavedAt: copy.snapshot.savedAt,
    occurredAt: copy.snapshot.savedAt,
    syncStatus: "pending",
  });
}

function open(name: string) {
  fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

const guidance = new RegExp(t("manifest.deck.recountOfflineGuidance"));

describe("the Deck's own chrome", () => {
  it("is the page's on a live departure, with the other phones named while a tap waits", () => {
    render(<DeckRollCall view={view(waiting)} controls={live()} details={null} page={PAGE} />);
    expect(screen.getByText("Live checkpoint")).toBeVisible();
    expect(screen.getByText("Live notice")).toBeVisible();
    expect(screen.getAllByText(t("manifest.deck.otherPhonesLater"))).toHaveLength(1);
    expect(screen.queryByText(t("manifest.deck.copyCaveat"))).toBeNull();
    expect(screen.queryByText(/^Saved .*Changes since then/)).toBeNull();
  });

  it("is the saved copy's own without a page", () => {
    render(<DeckRollCall view={view()} controls={controls()} details={null} />);
    expect(screen.getByText(/Two-Tank Reef · /)).toBeVisible();
    expect(screen.getByText(t("manifest.deck.copyCaveat"))).toBeVisible();
    expect(screen.getByText(/^Saved .*Changes since then/)).toBeInTheDocument();
  });

  it.each([
    ["a saved copy", controls, true],
    ["a live departure", live, false],
  ] as const)("says how to recount without signal on %s: %#", (_, ctx, told) => {
    const recount = view((copy) => {
      copy.snapshot.manifests[0].divers[0].recountRequired = true;
    });
    render(<DeckRollCall view={recount} controls={ctx()} details={null} />);
    expect(screen.queryAllByText(guidance)).toHaveLength(told ? 1 : 0);
    open("Priya Shah");
    expect(document.querySelector("#deck-flow [data-deck-screen], #deck-flow")).toHaveTextContent(
      t("manifest.deck.recountRequired"),
    );
    expect(screen.queryAllByText(guidance)).toHaveLength(told ? 2 : 0);
  });
});

describe.each(["Priya Shah", "Dana Divemaster"])("a live departure and %s", (name) => {
  const record = `Record ${name} aboard`;
  const undo = `Undo ${name}’s record`;

  it("takes a count while it is open and none once it closes", () => {
    const { rerender } = render(
      <DeckRollCall view={view()} controls={live()} details={null} page={PAGE} />,
    );
    open(name);
    expect(screen.getByRole("button", { name: record })).toBeEnabled();
    expect(screen.queryByText(t("manifest.deck.notCounted"))).toBeNull();
    rerender(<DeckRollCall view={view()} controls={live(true)} details={null} page={PAGE} />);
    expect(screen.queryByRole("button", { name: record })).toBeNull();
    expect(screen.getByText(t("manifest.deck.notCounted"))).toBeVisible();
  });

  it("offers no undo once it closes on the receipt", async () => {
    const saves = {
      record: vi.fn<OfflineTripControls["record"]>(async () => ({
        ok: true,
        observedAt: "2026-08-01T12:05:00.000Z",
        eventId: "first",
        pending: false,
      })),
    };
    const { rerender } = render(
      <DeckRollCall view={view()} controls={{ ...live(), ...saves }} details={null} page={PAGE} />,
    );
    open(name);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: record })));
    expect(screen.getByRole("button", { name: undo })).toBeEnabled();
    rerender(<DeckRollCall view={view()} controls={live(true)} details={null} page={PAGE} />);
    expect(screen.queryByRole("button", { name: undo })).toBeNull();
  });

  it("stays on the person and says DiveDay's own reason when it refuses", async () => {
    const refuses: OfflineTripControls = {
      ...live(),
      record: vi.fn(async () => ({ ok: false as const, message: "The boat is full." })),
    };
    render(<DeckRollCall view={view()} controls={refuses} details={null} page={PAGE} />);
    open(name);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: record })));
    expect(screen.getByRole("alert")).toHaveTextContent("The boat is full.");
    expect(screen.getByRole("heading", { name })).toBeVisible();
    expect(screen.queryByRole("button", { name: undo })).toBeNull();
  });
});

it("gives a short phone the face's room once the receipt says who", async () => {
  const people = { "b-priya": { photoPath: "/demo-staff/dana-reyes.webp" } };
  const ctx: OfflineTripControls = {
    ...controls(),
    live: { closed: false, people },
    record: vi.fn(async () => ({
      ok: true as const,
      observedAt: "2026-08-01T12:05:00.000Z",
      eventId: "first",
      pending: false,
    })),
  };
  render(<DeckRollCall view={view()} controls={ctx} details={null} page={PAGE} />);
  open("Priya Shah");
  const face = () =>
    document.querySelector("#deck-flow img")?.closest('[class*="max-height:640px"]');
  expect(face()).toBeNull();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" })),
  );
  expect(face()).not.toBeNull();
});
