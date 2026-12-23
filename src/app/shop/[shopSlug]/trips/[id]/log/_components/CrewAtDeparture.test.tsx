// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { IncidentExportDocument } from "@/lib/safety/incident-export-document";
import { CrewAtDeparture } from "./CrewAtDeparture";

afterEach(cleanup);

it("shows optional decorative crew portraits on screen and omits them when no paths are supplied", () => {
  const member = (fullName: string) => ({
    fullName,
    roles: [],
    currentRatings: [],
    buddyTeamNumbers: [],
    rollCall: [],
  });
  const doc: Pick<IncidentExportDocument, "crew" | "meta"> = {
    meta: {
      shopName: "Blue Mantis Divers",
      shopSlug: "blue-mantis",
      timezone: "America/New_York",
      depthUnit: "meters",
      tripId: "trip-1",
      tripTitle: "Two-Tank Reef",
      tripStartsAt: "2026-07-20T12:00:00.000Z",
      tripEndsAt: "2026-07-20T16:00:00.000Z",
      plannedDives: 2,
      checkpoints: [],
      generatedAt: "2026-07-21T13:30:00.000Z",
      generatedByName: "Dana Reyes",
    },
    crew: [member("Dana Reyes"), member("Sal Moretti")],
  };
  const props = {
    doc,
    t: staffTranslator("en-US"),
    dateTime: (s: string) => s,
    checkpointText: (s: string) => s,
    checkpointClass: "",
  };
  const view = render(
    <CrewAtDeparture {...props} crewPhotos={["/demo-staff/dana-reyes.webp", null]} />,
  );
  expect(screen.getByText("Dana Reyes")).toBeTruthy();
  expect(screen.getByText("Sal Moretti")).toBeTruthy();
  expect(view.container.querySelectorAll("img")).toHaveLength(1);
  expect(view.container.querySelector("img")).toHaveAttribute("alt", "");
  view.rerender(<CrewAtDeparture {...props} />);
  expect(view.container.querySelector("img")).toBeNull();
});
