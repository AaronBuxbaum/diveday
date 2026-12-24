// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { aCourse, aTrip } from "@/test/trip";
import { aTripRequirement } from "@/test/trip-requirement";
import { RequirementsSection } from "./RequirementsSection";
import type { SiteRequirement, Trip } from "./types";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const tripRow = (course: Trip["course"] = null) =>
  aTrip({
    id: "trip-1",
    title: "Two-Tank Reef",
    course,
    diveSite: { id: "site-1", name: "Molasses Reef" },
  });

const requirement = aTripRequirement({
  requiresWaiver: true,
  minimumCertificationLevel: "open_water",
});

/** A gate that, on the seeded two-site day, comes from the *second* tank. */
const deepGate: SiteRequirement = {
  minimumCertificationLevel: "advanced_open_water",
  requiredSpecialties: ["deep"],
  requiresNitrox: false,
};

const noop = () => {};

describe("RequirementsSection — which site the extra gate is attributed to", () => {
  it("names the one site a single-site trip visits", () => {
    render(
      <RequirementsSection
        action={noop}
        trip={tripRow()}
        requirement={requirement}
        siteRequirement={deepGate}
        siteNames={["Spiegel Grove"]}
        locale="en-US"
      />,
    );
    expect(screen.getByText(/Spiegel Grove/)).toBeTruthy();
    expect(screen.getByText(/also requires/)).toBeTruthy();
  });

  it("names every site a two-site trip visits, never just the first", () => {
    render(
      <RequirementsSection
        action={noop}
        trip={tripRow()}
        requirement={requirement}
        siteRequirement={deepGate}
        siteNames={["Molasses Reef", "Spiegel Grove"]}
        locale="en-US"
      />,
    );
    expect(screen.getByText(/Molasses Reef/)).toBeTruthy();
    expect(screen.getByText(/Spiegel Grove/)).toBeTruthy();
    // Plural subject takes the plural verb.
    expect(screen.getByText(/together require/)).toBeTruthy();
    expect(screen.queryByText(/also requires/)).toBeNull();
  });

  it("falls back to 'this site' rather than a wrong name when no site is chosen", () => {
    render(
      <RequirementsSection
        action={noop}
        trip={tripRow()}
        requirement={requirement}
        siteRequirement={deepGate}
        siteNames={[]}
        locale="en-US"
      />,
    );
    expect(screen.getByText(/This site/)).toBeTruthy();
    expect(screen.queryByText(/Molasses Reef/)).toBeNull();
  });

  it("keeps the same attribution on a course session, whose gate staff cannot edit", () => {
    render(
      <RequirementsSection
        action={noop}
        trip={tripRow(aCourse({ id: "course-1", title: "Deep Diver", slug: "deep-diver" }))}
        requirement={requirement}
        siteRequirement={deepGate}
        siteNames={["Molasses Reef", "Spiegel Grove"]}
        locale="en-US"
      />,
    );
    expect(screen.getByText(/Molasses Reef/)).toBeTruthy();
    expect(screen.getByText(/Spiegel Grove/)).toBeTruthy();
    // The course wording, plural — never the singular "requires".
    expect(screen.getByText(/sites’ own rules|sites’ own rules/)).toBeTruthy();
  });

  it("says nothing at all when no visited site demands anything", () => {
    render(
      <RequirementsSection
        action={noop}
        trip={tripRow()}
        requirement={requirement}
        siteRequirement={null}
        siteNames={["Molasses Reef", "Spiegel Grove"]}
        locale="en-US"
      />,
    );
    expect(screen.queryByText(/together require/)).toBeNull();
    expect(screen.queryByText(/also requires/)).toBeNull();
  });
});

/** Dock review of #3909: default and chosen Open Water board differently, so the form says which. */
describe("RequirementsSection — a default level (issue #3872)", () => {
  const render_ = (minimumCertificationIsDefault: boolean) =>
    render(
      <RequirementsSection
        action={noop}
        trip={tripRow()}
        requirement={{ ...requirement, minimumCertificationIsDefault }}
        siteRequirement={null}
        siteNames={[]}
        locale="en-US"
      />,
    );

  it("says the level is the starting one nobody set", () => {
    render_(true);
    expect(screen.getByText(/not a level anyone set/)).toBeTruthy();
  });

  it("says nothing of the kind once the level is chosen", () => {
    render_(false);
    expect(screen.queryByText(/not a level anyone set/)).toBeNull();
  });
});

describe("RequirementsSection, keeping Open Water", () => {
  const renderWith = (minimumCertificationIsDefault: boolean) =>
    render(
      <RequirementsSection
        action={noop}
        trip={tripRow()}
        requirement={{ ...requirement, minimumCertificationIsDefault }}
        siteRequirement={null}
        siteNames={[]}
        locale="en-US"
      />,
    );

  it("offers the box while the level is still the default", () => {
    renderWith(true);
    const box = screen.getByLabelText(staff("trips.requirements.keepLevel"));
    expect(instance(box, HTMLInputElement).name).toBe("keepLevelAsChosen");
    expect(instance(box, HTMLInputElement).checked).toBe(false);
  });

  it("does not offer it once a level has been chosen", () => {
    renderWith(false);
    expect(screen.queryByLabelText(/Keep this level/)).toBeNull();
  });
});
