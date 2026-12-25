// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { renderDiver } from "@/test/intl";
import { SetupRequestForm } from "./SetupRequestForm";

const diver = diverTranslator("en-US");

vi.mock("../actions", () => ({ submitSetupRequestAction: vi.fn() }));

afterEach(cleanup);

const renderForm = (props: Partial<Parameters<typeof SetupRequestForm>[0]> = {}) =>
  renderDiver(<SetupRequestForm source="pricing" systems={systems} {...props} />, "en-US", [
    "marketing.setUp",
    "common",
  ]);

const systems = [
  { slug: "fareharbor", name: "FareHarbor" },
  { slug: "eve", name: "EVE" },
];

/**
 * "Which one?": asked after a booking system or dive-shop software and nothing else, and already
 * answered for a reader who came from a switching guide's door.
 */
describe("SetupRequestForm, which system", () => {
  it("asks for contact details before optional migration routing", () => {
    const { container } = renderForm();
    const email = screen.getByRole("textbox", { name: "Email" });
    const tool = screen.getByRole("combobox", { name: /^Current tool/ });
    expect(email.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelectorAll('[name="currentSystem"][required]')).toHaveLength(0);
  });

  it("asks which one only after a booking system or dive-shop software", () => {
    renderForm();
    expect(screen.queryByText(diver("marketing.setUp.whichSystem"))).toBeNull();

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "paper" } });
    expect(screen.queryByText(diver("marketing.setUp.whichSystem"))).toBeNull();

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "booking_system" } });
    expect(screen.getByText(diver("marketing.setUp.whichSystem"))).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "FareHarbor" })).not.toBeChecked();
    expect(
      screen.getByRole("radio", { name: diver("marketing.setUp.anotherSystem") }),
    ).toHaveAttribute("value", "");

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "spreadsheet" } });
    expect(screen.queryByRole("radio", { name: "FareHarbor" })).toBeNull();
  });

  it("starts answered for a reader who came from a guide's door", () => {
    renderForm({
      source: "switching-fareharbor-concierge",
      preselect: { currentSystem: "booking_system", currentSystemGuide: "fareharbor" },
    });
    expect(screen.getByRole("combobox")).toHaveValue("booking_system");
    expect(screen.getByRole("radio", { name: "FareHarbor" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "FareHarbor" })).toHaveAttribute(
      "name",
      "currentSystemGuide",
    );
  });
});

describe("SetupRequestForm asks nothing about boat, shore or pool", () => {
  it("shows no box for what the shop runs, since every feature is on for a new shop", () => {
    renderForm();
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
  });
});
