// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StatusMark } from "@/components/ui/StatusMark";
import { offlineTripView } from "@/features/boarding/manifest-deck/trip-view";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { OfflineCounter } from "./Counter";
import { controls, savedCopy } from "./section-fixtures.test-support";

/**
 * **One counter row at a time**, drawn from a saved copy: what the row says,
 * whether it can be tapped, and whose statement an arrival is. The whole
 * screen's counter is `Counter.test.tsx`.
 */

afterEach(cleanup);

function arrival(
  syncStatus: "pending" | "applied",
): OfflineManifestEnvelope["arrivalEvents"][number] {
  return {
    clientEventId: `arrival-${syncStatus}`,
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    bookingId: "b-priya",
    status: "arrived",
    occurredAt: "2026-08-01T12:01:00.000Z",
    syncStatus,
  };
}

function counter(edit: (envelope: OfflineManifestEnvelope) => void = () => {}) {
  const envelope = savedCopy();
  edit(envelope);
  const view = offlineTripView(envelope, "departure");
  if (!view) throw new Error("the fixture carries a manifest");
  return view;
}

const priya = () => screen.getByRole("button", { name: /Priya Shah/ });
const marcus = () => screen.getByRole("button", { name: /Marcus Reed/ });

describe("OfflineCounter rows", () => {
  it("says a tap made here is waiting to send", () => {
    render(
      <OfflineCounter
        view={counter((e) => {
          e.arrivalEvents = [arrival("pending")];
        })}
        controls={controls()}
      />,
    );
    expect(priya()).toHaveTextContent("Checked in · waiting to send");
  });

  it("drops the waiting line once the tap is sent", () => {
    render(
      <OfflineCounter
        view={counter((e) => {
          e.arrivalEvents = [arrival("applied")];
        })}
        controls={controls()}
      />,
    );
    expect(priya()).toHaveTextContent("Checked in");
    expect(priya()).not.toHaveTextContent("waiting to send");
  });

  it("draws a checked mark for an arrival and an empty one for a seat still to check in", () => {
    const { container, unmount } = render(<StatusMark variant="checked" size="md" />);
    const checked = container.innerHTML;
    unmount();
    const empty = render(<StatusMark variant="unchecked" size="md" />);
    const unchecked = empty.container.innerHTML;
    empty.unmount();
    render(
      <OfflineCounter
        view={counter((e) => {
          e.arrivalEvents = [arrival("pending")];
        })}
        controls={controls()}
      />,
    );
    expect(priya().querySelector("svg")?.outerHTML).toBe(checked);
    expect(marcus().querySelector("svg")?.outerHTML).toBe(unchecked);
  });

  it("locks every seat on an expired copy", () => {
    const view = counter();
    view.expired = true;
    render(<OfflineCounter view={view} controls={controls()} />);
    expect(priya()).toBeDisabled();
    expect(marcus()).toBeDisabled();
  });

  it("locks only the seat that is saving", () => {
    render(
      <OfflineCounter view={counter()} controls={{ ...controls(), busyArrival: "b-priya" }} />,
    );
    expect(priya()).toBeDisabled();
    expect(marcus()).toBeEnabled();
  });

  it("names a blocked diver's reasons without calling them not here", () => {
    render(
      <OfflineCounter
        view={counter((e) => {
          e.snapshot.manifests[0].divers[0].readiness = {
            status: "blocked",
            blockers: [{ code: "waiver_not_sent", text: "Waiver not signed" }],
          };
        })}
        controls={controls()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Priya Shah/ })).toBeNull();
    const line = screen.getByText("Waiver not signed");
    expect(line.textContent).toBe("Waiver not signed");
    expect(screen.queryByText(/Not here/)).toBeNull();
  });

  it("dims a seat already checked in, and only that one", () => {
    const view = counter((copy) => copy.arrivalEvents.push(arrival("applied")));
    render(<OfflineCounter view={view} controls={controls()} />);
    expect(priya().className.split(" ")).toContain("opacity-70");
    expect(marcus().className.split(" ")).not.toContain("opacity-70");
  });
});
