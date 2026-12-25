// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { buttonClass } from "@/components/ui/button";
import {
  controls,
  diver,
  view,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineTripControls } from "./controls";
import { OfflineDeckDelivery, OfflineDeckReference, OfflineDeckSafety } from "./DeckNotices";
import type { OfflineTripView } from "./trip-view";

const staff = staffTranslator("en-US");

/**
 * **What the offline Deck says before anyone taps**: the safety lines, the
 * passenger split and the copy's delivery state, each read off one saved view.
 * The decompression, certified-total and training lines are `DeckNotices.test.tsx`.
 */

afterEach(cleanup);

function edited(edit: (trip: OfflineTripView) => void) {
  const trip = view();
  edit(trip);
  return trip;
}

describe("OfflineDeckSafety", () => {
  it("names a single person who needs a recount", () => {
    render(
      <OfflineDeckSafety
        view={edited((trip) => {
          trip.manifest.divers[0].recountRequired = true;
        })}
        controls={controls()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/^1 person needs a recount/);
  });

  it("does not send a live departure online to recount", () => {
    render(
      <OfflineDeckSafety
        view={edited((trip) => {
          trip.manifest.divers[0].recountRequired = true;
        })}
        controls={{ ...controls(), live: { closed: false, people: {} } }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/^1 person needs a recount$/);
  });

  it("names how many people need a recount, divers and crew together", () => {
    render(
      <OfflineDeckSafety
        view={edited((trip) => {
          trip.manifest.divers[0].recountRequired = true;
          trip.manifest.crew[0].recountRequired = true;
        })}
        controls={controls()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/^2 people need a recount Recount online/);
  });

  it("names an earlier observation that needs review", () => {
    render(
      <OfflineDeckSafety
        view={edited((trip) => {
          trip.manifest.crew[0].historicalReviewRequired = true;
        })}
        controls={controls()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "An earlier observation for 1 person needs review",
    );
  });

  it("says nothing on a clean copy", () => {
    const { container } = render(<OfflineDeckSafety view={view()} controls={controls()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says a missing person from the count before, and goes back to it", () => {
    const ctx = controls();
    render(
      <OfflineDeckSafety
        view={edited((trip) => {
          trip.previousGaps = new Map([
            [
              trip.checkpoint,
              { kind: "unmarked", checkpoint: "after_dive_1", divers: 0, crew: 0, missing: 1 },
            ],
          ]);
        })}
        controls={ctx}
      />,
    );
    const back = screen.getByRole("button", { name: "Back to dive 1" });
    expect(back).toHaveClass(
      ...buttonClass({ variant: "link", size: "sm", flush: true }).split(" "),
    );
    fireEvent.click(back);
    expect(ctx.setCheckpoint).toHaveBeenCalledExactlyOnceWith("after_dive_1");
  });

  it.each([
    [
      "with nobody missing",
      { kind: "unmarked", checkpoint: "after_dive_1", divers: 2, crew: 0, missing: 0 },
    ],
    ["for a count nobody started", { kind: "not_counted", checkpoint: "after_dive_1" }],
  ] as const)("leaves the count before to the checkpoint switch %s", (_, gap) => {
    render(
      <OfflineDeckSafety
        view={edited((trip) => {
          trip.previousGaps = new Map([[trip.checkpoint, gap]]);
        })}
        controls={controls()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Back to dive/ })).toBeNull();
  });
});

describe("OfflineDeckReference", () => {
  it("splits the passengers aboard by kind, leaving out who is off the boat", () => {
    render(
      <OfflineDeckReference
        view={edited((trip) => {
          trip.manifest.divers = [
            { ...diver("b-1", "Ana"), participantType: "diver" },
            { ...diver("b-2", "Ben"), participantType: "snorkeler" },
            { ...diver("b-3", "Cy"), participantType: "rider" },
            { ...diver("b-4", "Di"), participantType: "rider" },
          ];
          trip.offBoat = [false, false, false, true];
        })}
        controls={controls()}
      />,
    );
    expect(screen.getByText(/diver/)).toHaveTextContent(/^1 diver · 1 snorkeler · 1 rider$/);
  });

  it("says nothing of kinds on an all-diver boat with no buddy teams", () => {
    const { container } = render(<OfflineDeckReference view={view()} controls={controls()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says buddy teams are read-only here when the copy carries any", () => {
    render(
      <OfflineDeckReference
        view={edited((trip) => {
          trip.anyBuddies = true;
        })}
        controls={controls()}
      />,
    );
    expect(screen.getByText(/Buddy teams are shown as saved/)).toBeVisible();
  });
});

describe("OfflineDeckDelivery", () => {
  function delivery(
    edit: (trip: OfflineTripView) => void = () => {},
    patch: Partial<OfflineTripControls> = {},
  ) {
    const { container } = render(
      <OfflineDeckDelivery view={edited(edit)} controls={{ ...controls(), ...patch }} />,
    );
    return container;
  }
  const caveat = () => screen.getByText(staff("manifest.deck.copyCaveat"));

  it("says only the caveat, quietly, on a fresh copy", () => {
    const box = delivery();
    expect(box.querySelectorAll("p")).toHaveLength(1);
    expect(box).toHaveTextContent(/^Saved copy · Check who’s on the boat$/);
    expect(caveat()).toHaveClass("text-muted");
    expect(caveat()).not.toHaveClass("text-danger");
  });

  it("says nobody answered, without a freshness word, on a fresh copy served for want of an answer", () => {
    delivery(() => {}, { servedWithoutAnswer: true });
    expect(screen.getByText(staff("shared.connectivity.unansweredWithCopy"))).toBeVisible();
    expect(screen.queryByText(/Saved on this device/)).toBeNull();
  });

  it("says an aging copy's age", () => {
    delivery((trip) => {
      trip.freshness = "aging";
    });
    expect(screen.getByText("Saved on this device · Aging copy")).toBeVisible();
    expect(caveat()).toHaveClass("text-muted");
  });

  it("says a stale copy's caveat in danger ink", () => {
    delivery((trip) => {
      trip.freshness = "stale";
    });
    expect(screen.getByText("Saved on this device · Stale copy")).toBeVisible();
    expect(caveat()).toHaveClass("font-semibold", "text-danger");
  });

  it("says an expired copy cannot board anyone, in danger ink", () => {
    delivery((trip) => {
      trip.expired = true;
    });
    expect(screen.queryByText(staff("manifest.deck.copyCaveat"))).toBeNull();
    expect(screen.getByText(/has expired and can’t be used to board divers/)).toHaveClass(
      "text-danger",
    );
  });

  it("counts a change waiting to send", () => {
    delivery((trip) => {
      trip.pending = 1;
    });
    expect(
      screen.getByText(staff("trips.offlineManifestManager.reconcilePendingOne")),
    ).toBeVisible();
  });

  it("counts the changes waiting to send, and says it once", () => {
    const pending = "2 changes waiting to send.";
    delivery(
      (trip) => {
        trip.pending = 2;
      },
      { message: pending },
    );
    expect(screen.getAllByText(pending)).toHaveLength(1);
  });

  it("counts the changes that need a look", () => {
    delivery((trip) => {
      trip.rejected = 1;
    });
    expect(screen.getByText(/^1 change needs a look/)).toHaveClass("text-danger");
  });

  it("offers the live manifest once DiveDay answers a copy served without it", () => {
    delivery(() => {}, { servedWithoutAnswer: true, liveOffer: "/shop/blue-mantis/trips/trip-1" });
    expect(
      screen.getByRole("link", { name: staff("shared.offlineManifest.single.openLiveManifest") }),
    ).toHaveAttribute("href", "/shop/blue-mantis/trips/trip-1");
  });

  it.each([
    ["a copy the crew opened", { liveOffer: "/shop/blue-mantis/trips/trip-1" }],
    ["while DiveDay is still silent", { servedWithoutAnswer: true, liveOffer: null }],
  ])("offers no live manifest on %s", (_, patch) => {
    delivery(() => {}, patch);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(staff("shared.offlineManifest.single.liveAnswering"))).toBeNull();
  });

  it("shows the status line, but not the routine saved-here line", () => {
    delivery(() => {}, { message: "That tap was not saved." });
    expect(screen.getByText("That tap was not saved.")).toBeVisible();
    cleanup();
    const saved = controls().t("shared.offlineManifest.single.record.saved");
    delivery(() => {}, { message: saved });
    expect(screen.queryByText(saved)).toBeNull();
  });
});
