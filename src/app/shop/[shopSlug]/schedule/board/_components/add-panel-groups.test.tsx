// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import {
  CapacityField,
  CourseSelect,
  DayKindSelects,
  DescriptionAndPrivacy,
  PanelFooter,
  PatternCrew,
  PatternNote,
  PayAtBookingGroup,
  PriceInputGroup,
  RepeatGroup,
  RequestPlanBrief,
} from "./add-panel-groups";
import type { BuilderMoreOptions, BuilderOptions } from "./builder-types";

afterEach(cleanup);

const PRICE = { step: "0.01", max: 100_000, placeholder: "$0.00" };
const OPTIONS: BuilderOptions = {
  courses: [
    {
      id: "c1",
      title: "Open Water",
      agency: "PADI",
      priceLabel: "$250.00 per diver, the course’s price",
    },
    { id: "c2", title: "Rescue", agency: "", priceLabel: null },
  ],
  diveSites: [],
  boats: [{ id: "b1", name: "Mantis II", capacity: 14 }],
  lenses: [{ id: "l1", title: "Night" }],
};

const MORE: BuilderMoreOptions = {
  weekdayNames: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  minDays: 1,
  maxDays: 7,
};

describe("CapacityField", () => {
  it("warns when passenger places exceed boat capacity after assigned crew reserves places", () => {
    const { rerender } = renderStaff(
      <CapacityField capacity={7} boatCapacity={8} assignedCrewCount={2} setCapacity={vi.fn()} />,
    );
    expect(
      screen.getByText("Passenger places exceed the capacity left after assigned crew (6)."),
    ).toBeTruthy();
    rerender(
      <CapacityField capacity={6} boatCapacity={8} assignedCrewCount={2} setCapacity={vi.fn()} />,
    );
    expect(
      screen.queryByText("Passenger places exceed the capacity left after assigned crew (6)."),
    ).toBeNull();
  });
});

describe("PayAtBookingGroup", () => {
  it("leaves the submission while collapsed, and offers its four boxes when open", () => {
    const { container, rerender } = renderStaff(
      <PayAtBookingGroup price={PRICE} expanded={false} />,
    );
    const group = container.querySelector("fieldset");
    expect(group?.hidden).toBe(true);
    expect(group?.disabled).toBe(true);
    rerender(<PayAtBookingGroup price={PRICE} expanded={true} />);
    for (const name of [
      "depositDollars",
      "cancellationWindowHours",
      "minimumBookings",
      "minimumDecisionHours",
    ]) {
      expect(container.querySelector(`input[name="${name}"]`), name).not.toBeNull();
    }
    expect(container.querySelector("fieldset")?.disabled).toBe(false);
  });
});

describe("RepeatGroup", () => {
  it("keeps cadence out of collapsed submissions and includes it when expanded", () => {
    const { container, rerender } = renderStaff(
      <form>
        <RepeatGroup more={MORE} startDate="2026-08-21" expanded={false} />
      </form>,
    );
    const form = container.querySelector("form");
    const cadence = container.querySelector<HTMLSelectElement>(
      'select[name="repeatIntervalWeeks"]',
    );

    if (!form || !cadence) throw new Error("RepeatGroup should render its form controls");
    expect(cadence).toBeDisabled();
    expect([...new FormData(form).keys()]).not.toContain("repeatIntervalWeeks");

    rerender(
      <form>
        <RepeatGroup more={MORE} startDate="2026-08-21" expanded={true} />
      </form>,
    );
    const expandedCadence = container.querySelector<HTMLSelectElement>(
      'select[name="repeatIntervalWeeks"]',
    );
    if (!expandedCadence) throw new Error("Expanded RepeatGroup should render its cadence");
    expect(expandedCadence).toBeEnabled();
    fireEvent.change(expandedCadence, { target: { value: "1" } });

    expect([...new FormData(form).entries()]).toContainEqual(["repeatIntervalWeeks", "1"]);
    expect([...new FormData(form).entries()]).toContainEqual(["repeatWeekday", "5"]);
  });
});

describe("PriceInputGroup", () => {
  it("shows the catalog course price without submitting a separate trip price", () => {
    const { container } = renderStaff(
      <PriceInputGroup price={PRICE} coursePriceLabel="$250.00 per diver, the course’s price" />,
    );
    expect(screen.getByText("$250.00 per diver, the course’s price")).toBeTruthy();
    const input = container.querySelector<HTMLInputElement>('input[name="priceDollars"]');
    expect(input?.hidden).toBe(true);
    expect(input?.disabled).toBe(true);
  });
});

describe("CourseSelect", () => {
  it("groups courses under their agency, a blank agency under Other", () => {
    renderStaff(
      <CourseSelect
        options={OPTIONS}
        initialCourse={null}
        onCourse={false}
        courseId=""
        setCourseId={vi.fn()}
      />,
    );
    expect(screen.getByRole("group", { name: "PADI" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Other agency" })).toBeTruthy();
  });

  it("keeps the course it was opened for while the catalogue is in flight", () => {
    renderStaff(
      <CourseSelect
        options={null}
        initialCourse={{ id: "c9", title: "Deep", requirement: "Advanced" }}
        onCourse={true}
        courseId="c9"
        setCourseId={vi.fn()}
      />,
    );
    expect(screen.getByRole("option", { name: "Deep" })).toBeTruthy();
    // No "Loading…" option: the box pulses, busy, and says no word (A33).
    expect(screen.queryByRole("option", { name: /loading/i })).toBeNull();
    expect(screen.getByRole("combobox").getAttribute("aria-busy")).toBe("true");
  });
});

describe("PatternCrew and PatternNote", () => {
  it("say nothing without a pattern or a crew", () => {
    const { container } = renderStaff(
      <>
        <PatternCrew crew={[]} removeCrew={vi.fn()} crewNames="" />
        <PatternNote pattern={null} weekdayNames={[]} startBlank={vi.fn()} />
      </>,
    );
    expect(container.innerHTML).toBe("");
  });

  it("posts each usual crew member and lets one be removed", () => {
    const removeCrew = vi.fn();
    const { container } = renderStaff(
      <PatternCrew
        crew={[{ id: "p1", name: "Keiko" }]}
        removeCrew={removeCrew}
        crewNames="Keiko"
      />,
    );
    expect(container.querySelector('input[name="crewPersonIds"]')?.getAttribute("value")).toBe(
      "p1",
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove: Keiko" }));
    expect(removeCrew.mock.calls).toEqual([["p1"]]);
  });
});

describe("RequestPlanBrief", () => {
  it("ticks every request it was opened for", () => {
    renderStaff(
      <RequestPlanBrief
        requestPlan={{
          estimatedDivers: 3,
          suggestedCapacity: 4,
          suggestedDivemasters: 0,
          diversPerDivemaster: 6,
          requests: [
            { id: "r1", name: "Ana", subject: "Wreck day", divers: 2, quote: null },
            { id: "r2", name: "Ben", subject: "Night dive", divers: 1, quote: null },
          ],
        }}
      />,
    );
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[name="interestId"]')];
    expect(boxes.map((box) => [box.value, box.checked])).toEqual([
      ["r1", true],
      ["r2", true],
    ]);
  });

  it("says a charter's whole-boat quote under its request, and only there", () => {
    renderStaff(
      <RequestPlanBrief
        requestPlan={{
          estimatedDivers: 6,
          suggestedCapacity: 8,
          suggestedDivemasters: 0,
          diversPerDivemaster: 6,
          requests: [
            {
              id: "r1",
              name: "Ana",
              subject: "Whole boat",
              divers: 6,
              quote: "Quoted $1,800 for the whole boat. The price is set separately.",
            },
            { id: "r2", name: "Ben", subject: "Night dive", divers: 1, quote: null },
          ],
        }}
      />,
    );
    expect(screen.getAllByText(/Quoted \$1,800 for the whole boat/)).toHaveLength(1);
  });
});

describe("DayKindSelects", () => {
  it("submits a single mode rather than asking", () => {
    const { container } = renderStaff(
      <DayKindSelects
        options={{ courses: [], diveSites: [] }}
        offeredModes={["boat"]}
        diveMode="boat"
        setDiveMode={vi.fn()}
        selectedBoatId=""
        setSelectedBoatId={vi.fn()}
        setCapacity={vi.fn()}
        defaultLensId={undefined}
      />,
    );
    const mode = container.querySelector<HTMLInputElement>('input[name="diveMode"]');
    expect(mode?.type).toBe("hidden");
    expect(mode?.value).toBe("boat");
  });

  it("starts passenger places from a picked boat's maximum total occupants", () => {
    const setCapacity = vi.fn();
    const { container } = renderStaff(
      <DayKindSelects
        options={OPTIONS}
        offeredModes={["boat", "shore"]}
        diveMode="boat"
        setDiveMode={vi.fn()}
        selectedBoatId=""
        setSelectedBoatId={vi.fn()}
        setCapacity={setCapacity}
        defaultLensId={undefined}
      />,
    );
    const boat = instance(container.querySelector('select[name="boatId"]'), HTMLSelectElement);
    fireEvent.change(boat, { target: { value: "b1" } });
    expect(setCapacity).toHaveBeenCalledWith(14);
    expect(container.querySelector('select[name="lensId"]')).not.toBeNull();
  });
});

describe("DescriptionAndPrivacy and PanelFooter", () => {
  it("disable the expanded-only controls while collapsed", () => {
    const { container } = renderStaff(<DescriptionAndPrivacy expanded={false} />);
    expect(
      container.querySelector<HTMLTextAreaElement>('textarea[name="description"]')?.disabled,
    ).toBe(true);
    expect(container.querySelector<HTMLInputElement>('input[name="isPrivate"]')?.disabled).toBe(
      true,
    );
  });

  it("toggles the depth and hands Cancel back", () => {
    const toggle = vi.fn();
    const cancel = vi.fn();
    renderStaff(<PanelFooter expanded={false} toggleExpanded={toggle} onCancel={cancel} />);
    fireEvent.click(screen.getByRole("button", { name: /More options/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
