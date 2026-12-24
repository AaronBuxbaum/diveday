// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { type GearTerms, startingGear } from "@/lib/bookings/booking-party";
import type { LastGear, RentalPricing } from "@/lib/gear/rentals";
import { renderDiver } from "@/test/intl";
import { BookingGearFields } from "./BookingGearFields";

const pricing: RentalPricing = {
  setCents: 4500,
  perItemCents: {
    bcd: 1500,
    regulator: 1500,
    wetsuit: 1200,
    fins: 800,
    weights: 500,
    dive_computer: 1000,
    gopro: 2000,
  },
  nitroxCents: 1200,
};

const rentalItems = [
  "bcd",
  "regulator",
  "wetsuit",
  "fins",
  "weights",
  "dive_computer",
  "gopro",
  "nitrox",
];

afterEach(cleanup);

/** The picker as the booking form holds it: started from the terms, and answering its own changes. */
function GearStep({
  rentalItems,
  course,
  pricing,
  plannedDives,
  asLastTime = null,
  ...step
}: GearTerms &
  Omit<ComponentProps<typeof BookingGearFields>, "terms" | "choice" | "onChange" | "asLastTime"> & {
    asLastTime?: LastGear | null;
  }) {
  const terms = { rentalItems, course, pricing, plannedDives };
  const start = startingGear(terms, step.participantType ?? "diver", asLastTime);
  const [choice, setChoice] = useState(start);
  return (
    <BookingGearFields
      {...step}
      terms={terms}
      choice={choice}
      onChange={setChoice}
      asLastTime={start.wantsGear}
    />
  );
}

/** Open the per-diver disclosure — gear is opt-in, so nothing is offered until then. */
function askForGear() {
  fireEvent.click(screen.getByLabelText("Need rental gear?"));
}

describe("BookingGearFields", () => {
  it("asks one question and offers no gear until the diver says yes", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    expect(screen.getByLabelText("Need rental gear?")).not.toBeChecked();
    expect(screen.getByText(/you won’t be charged for gear/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^BCD/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/I.d like nitrox/)).not.toBeInTheDocument();
  });

  // The regression this component exists to prevent: every core item used to
  // arrive pre-ticked, so a diver who owns a full kit was billed for six paid
  // line items unless they unticked each one, per party member.
  it("pre-checks no paid item once the picker opens", () => {
    const { container } = renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    askForGear();

    for (const box of container.querySelectorAll<HTMLInputElement>(
      'input[name^="gear-0-"], input[name="nitrox-0"]',
    )) {
      expect(box).not.toBeChecked();
    }
    expect(screen.queryByText(/Gear for this diver/)).not.toBeInTheDocument();
  });

  it("reports a zero subtotal for a diver who never opens the gear question", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    expect(screen.queryByText(/Gear for this diver/)).not.toBeInTheDocument();
  });

  it("drops every pick when the diver closes the question again", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    askForGear();
    fireEvent.click(screen.getByLabelText(/^BCD/));
    expect(screen.getByText("Gear for this diver: $15.00")).toBeInTheDocument();

    askForGear();
    expect(screen.queryByText(/Gear for this diver/)).not.toBeInTheDocument();
  });

  it("explains the jargon it just put in front of a newcomer, one hover away", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    askForGear();

    for (const [item, detail] of [
      ["BCD", /inflatable vest you wear that holds your tank/i],
      ["Regulator", /mouthpiece and hose that let you breathe/i],
      ["Nitrox", /breathing gas with extra oxygen/i],
    ] as const) {
      const trigger = screen.getByRole("button", { name: `About ${item}` });
      const describedBy = trigger.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy ?? "")?.textContent).toMatch(detail);
    }

    // The checkbox's own accessible name stays the bare item — the definition
    // is a description, never folded into what the control is called.
    expect(screen.getByRole("checkbox", { name: "BCD" })).toBeInTheDocument();
  });

  it("uses the diver-N heading once shown for more than one party member", () => {
    renderDiver(
      <GearStep
        index={1}
        showDiverLabel
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    expect(screen.getByText("Diver 2’s gear")).toBeInTheDocument();
    expect(screen.queryByText("Rental gear")).not.toBeInTheDocument();
  });

  it("field names carry the party index, so bookSpot can parse each diver separately", () => {
    const { container } = renderDiver(
      <GearStep
        index={2}
        showDiverLabel
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    fireEvent.click(screen.getByLabelText("Need rental gear?"));
    expect(container.querySelector('input[name="gear-2-bcd"]')).not.toBeNull();
    expect(container.querySelector('input[name="gear-2-gopro"]')).not.toBeNull();
    expect(container.querySelector('input[name="nitrox-2"]')).not.toBeNull();
  });

  it("offers no nitrox on a course taught on air, however much the shop fills", () => {
    // Two gates, not one (`nitroxAvailableOn`): an Open Water class runs on
    // air, so its sessions must not advertise a fill the course cannot give —
    // and no student on one holds the verified card a fill needs anyway.
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={{ nitroxCompatible: false, includedRentalKinds: [] }}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    askForGear();
    // The rest of the kit is untouched — this closes one box, not the picker.
    expect(screen.getByLabelText(/^BCD/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/I.d like nitrox/)).not.toBeInTheDocument();
  });

  it("keeps the nitrox box on a course that does run on it", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={{ nitroxCompatible: true, includedRentalKinds: [] }}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    askForGear();
    expect(screen.getByLabelText(/I.d like nitrox/)).toBeInTheDocument();
  });

  it("quotes the set price once the diver picks the whole core kit, and adds nitrox on top", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );

    askForGear();
    for (const label of [/^BCD/, /^Regulator/, /^Wetsuit/, /^Fins/, /^Dive computer/]) {
      fireEvent.click(screen.getByLabelText(label));
    }
    // Five of the six core pieces, priced individually, come to
    // 1500+1500+1200+800+1000 = $60.00 — more than the $45.00 set, so the
    // cheaper set price applies even though one piece is missing (H-20260724-initial-gear-policy-sizing, HD-9).
    expect(screen.getByText("Gear for this diver: $45.00")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/^Weights/));
    expect(screen.getByText("Gear for this diver: $45.00")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/I.d like nitrox/));
    // Nitrox is $12/dive × 2 planned dives = $24, added on top of the $45 set.
    expect(screen.getByText("Gear for this diver: $69.00")).toBeInTheDocument();
  });

  it("renders nothing when the shop has priced no rental gear online", () => {
    const { container } = renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={{ setCents: null, perItemCents: {}, nitroxCents: null }}
        plannedDives={2}
        currency="usd"
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("holds every item's info marker on one line, whatever its price's length", () => {
    // The same pill as the gear step on /ready, and the same drift: the marker sits before the
    // price, so "$8.00" against "$15.00" walked it a figure down the column.
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={["bcd", "regulator", "weights"]}
        course={null}
        pricing={{ ...pricing, perItemCents: { ...pricing.perItemCents, bcd: 800 } }}
        plannedDives={2}
        currency="usd"
      />,
    );
    askForGear();
    for (const [item, own] of [
      ["BCD", "$8.00"],
      ["Regulator", "$15.00"],
      ["Weights", "$5.00"],
    ] as const) {
      const price = screen.getByRole("checkbox", { name: item }).closest("label")
        ?.parentElement?.lastElementChild;
      expect(price, item).toHaveClass("tabular-nums", "text-end");
      const shown = [...(price?.children ?? [])].filter((c) => !c.hasAttribute("aria-hidden"));
      expect(
        shown.map((c) => c.textContent),
        item,
      ).toEqual([own]);
      const held = price?.querySelector("[aria-hidden='true']");
      expect(held?.textContent ?? own, item).toBe("$15.00");
    }
  });
});

/**
 * **"As on your last trip"**: a known diver's own slot starts from what their last trip carried,
 * said so, and every box stays theirs to untick.
 */
describe("BookingGearFields as on the last trip", () => {
  it("starts open with last trip's gear and nitrox ticked, and says why", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
        asLastTime={{ nitrox: true, rentedKinds: ["bcd", "drysuit"] }}
      />,
    );
    expect(screen.getByLabelText("Need rental gear?")).toBeChecked();
    expect(screen.getByLabelText(/^BCD/)).toBeChecked();
    expect(screen.getByLabelText(/^Regulator/)).not.toBeChecked();
    expect(screen.getByLabelText(/I.d like nitrox/)).toBeChecked();
    expect(screen.getByText("Ticked as on your last trip")).toBeInTheDocument();
  });

  it("starts closed and says nothing about a last trip without one", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={null}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
        asLastTime={null}
      />,
    );
    expect(screen.getByLabelText("Need rental gear?")).not.toBeChecked();
    expect(screen.queryByText("Ticked as on your last trip")).not.toBeInTheDocument();
  });
});

/** **A course whose fee includes the gear**: the booking form puts no rental on the card. */
describe("BookingGearFields on a course that includes the gear", () => {
  it("asks nothing and charges nothing when the course runs on air", () => {
    const { container } = renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={{ nitroxCompatible: false, includedRentalKinds: ["bcd", "regulator", "weights"] }}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
        asLastTime={{ nitrox: false, rentedKinds: ["bcd", "regulator", "wetsuit"] }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/Gear for this diver/)).not.toBeInTheDocument();
  });

  it("offers only the nitrox fill, at its price, with no rental line", () => {
    const { container } = renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={{ nitroxCompatible: true, includedRentalKinds: ["bcd", "regulator", "weights"] }}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
        asLastTime={{ nitrox: false, rentedKinds: ["bcd", "wetsuit"] }}
      />,
    );
    expect(screen.queryByLabelText("Need rental gear?")).not.toBeInTheDocument();
    expect(container.querySelectorAll('input[name^="gear-0-"]')).toHaveLength(0);
    // No rental piece's price anywhere: not the set's, not the BCD's.
    expect(container.textContent).not.toMatch(/\$45\.00|\$15\.00/);
    expect(screen.queryByText(/Gear for this diver/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("I’d like nitrox ($12.00 per dive)"));
    // Two dives of nitrox, and no "Gear for this diver" line to say it twice.
    expect(screen.queryByText(/Gear for this diver/)).not.toBeInTheDocument();
  });

  it("still offers the rental gear on a course that does not include it", () => {
    renderDiver(
      <GearStep
        index={0}
        showDiverLabel={false}
        rentalItems={rentalItems}
        course={{ nitroxCompatible: true, includedRentalKinds: [] }}
        pricing={pricing}
        plannedDives={2}
        currency="usd"
      />,
    );
    askForGear();
    expect(screen.getByLabelText(/^BCD/)).toBeInTheDocument();
  });
});
