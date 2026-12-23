// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { buildTripManifest } from "@/lib/boarding/manifests";
import { instance } from "@/test/narrow";
import { boardedAt, diver, t } from "./diver-roll-call.test-support";
import { crewMember, tripManifest } from "./manifest-page.test-support";
import { PrintedSoulsOnBoard } from "./PrintedSoulsOnBoard";

afterEach(cleanup);

const OTHER_BOAT = { tripId: "other", title: "Spiegel Grove two-tank" };

describe("PrintedSoulsOnBoard", () => {
  it("prints on paper only, and qualifies the count when another boat claims a crew member", () => {
    const { container } = render(
      <PrintedSoulsOnBoard
        manifest={tripManifest({
          crew: [crewMember({ clashes: [OTHER_BOAT] })],
        })}
        vesselName={null}
        t={t}
      />,
    );
    const line = instance(container.querySelector("p"), HTMLElement);
    expect(line).toHaveTextContent(t("manifest.soulsOnBoardCrewToConfirm", { count: 1 }));
  });

  it("never offers the overlap as a reason after a dive, or once the crew member is tapped", () => {
    // Adversarial review: a divemaster also rostered elsewhere and
    // marked not back aboard after dive 2 sat under "confirm who sails".
    const clash = crewMember({ clashes: [OTHER_BOAT] });
    const sentence = t("manifest.soulsOnBoardCrewToConfirm", { count: 1 });
    const afterDive = render(
      <PrintedSoulsOnBoard
        manifest={tripManifest({ crew: [clash] })}
        vesselName={null}
        isDeparture={false}
        t={t}
      />,
    );
    expect(afterDive.container).not.toHaveTextContent(sentence);
    cleanup();
    const tapped = render(
      <PrintedSoulsOnBoard
        manifest={tripManifest({
          crew: [{ ...clash, rollCall: boardedAt() }],
        })}
        vesselName={null}
        isDeparture
        t={t}
      />,
    );
    expect(tapped.container).not.toHaveTextContent(sentence);
  });

  it("says nothing more when no crew member is claimed twice", () => {
    render(
      <PrintedSoulsOnBoard
        manifest={tripManifest({ crew: [crewMember()] })}
        vesselName={null}
        t={t}
      />,
    );
    expect(
      screen.queryByText(t("manifest.soulsOnBoardCrewToConfirm", { count: 1 }), { exact: false }),
    ).toBeNull();
  });
});

/**
 * **The figure read over the radio counts everyone aboard**: divers,
 * snorkelers and riders are all passengers, and the crew add to them. One of
 * each passenger and two crew is five souls, and nothing else pins that.
 */
describe("the printed souls-on-board figure", () => {
  it("counts every passenger, whatever they came to do, plus the crew", () => {
    const manifest = buildTripManifest({
      trip: tripManifest().trip,
      crew: [
        crewMember(),
        crewMember({ id: "00000000-0000-4000-8000-0000000000c2", fullName: "Tom Reyes" }),
      ],
      divers: [
        diver({ bookingId: "00000000-0000-4000-8000-000000000001", participantType: "diver" }),
        diver({ bookingId: "00000000-0000-4000-8000-000000000002", participantType: "snorkeler" }),
        diver({ bookingId: "00000000-0000-4000-8000-000000000003", participantType: "rider" }),
      ],
    });
    const { container } = render(
      <PrintedSoulsOnBoard manifest={manifest} vesselName={null} t={t} />,
    );
    const line = instance(container.querySelector("p"), HTMLElement);
    expect(line.textContent).toMatch(/Passengers 3 \(.*\) · Crew 2 · Souls on board 5$/);
  });

  it("names the boat the departure sails on first (fourth review, item 11)", () => {
    const { container } = render(
      <PrintedSoulsOnBoard manifest={tripManifest()} vesselName="Mantis I" t={t} />,
    );
    expect(instance(container.querySelector("p"), HTMLElement).textContent).toMatch(/^Mantis I · /);
  });
});
