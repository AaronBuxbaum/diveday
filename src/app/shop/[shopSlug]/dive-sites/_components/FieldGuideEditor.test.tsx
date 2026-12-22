// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REPEATING_ITEM_CARD_CLASS,
  repeatingItemRemoveClass,
} from "@/components/editor/RepeatingItemCard";
import { renderStaff } from "@/test/staff-intl";
import { FieldGuideEditor } from "./FieldGuideEditor";

vi.mock("@/app/actions/marine-life-request", () => ({ requestMarineLifeSpecies: vi.fn() }));

afterEach(cleanup);

const copy = {
  searchLabel: "Find a species",
  add: "Add",
};

/**
 * **The species box and its Add are one row, so they are one size**: `md`, with 16px type
 * (`dive-site-edit`).
 */
describe("FieldGuideEditor", () => {
  it("gives the species box and Add the md height and 16px type, and neither the sm or field size", () => {
    renderStaff(<FieldGuideEditor initialSlugs={[]} catalog={[]} />);
    const box = screen.getByRole("combobox", { name: copy.searchLabel });
    const add = screen.getByRole("button", { name: copy.add });
    expect(box).toHaveClass("min-h-12", "text-base");
    expect(box).not.toHaveClass("min-h-11");
    expect(add).toHaveClass("min-h-12", "text-base");
    expect(add).not.toHaveClass("text-sm");
  });

  it("draws each chosen species on the repeating-item card, its name and Remove at its head", () => {
    // It was a grey card at 12px of padding with a grey Remove at the end of
    // the Up/Down row, the fourth way the editors drew a repeating item.
    renderStaff(
      <FieldGuideEditor
        initialSlugs={["stoplight-parrotfish"]}
        catalog={[
          {
            slug: "stoplight-parrotfish",
            name: "Stoplight parrotfish",
            scientificName: "Sparisoma viride",
            kind: "Reef fish",
            description: "A heavy-beaked grazer.",
            imageUrl: "/marine-life/stoplight-parrotfish.jpg",
          },
        ]}
      />,
    );
    const card = screen.getByRole("listitem");
    const header = card.firstElementChild;
    const remove = screen.getByRole("button", {
      name: "Remove Stoplight parrotfish from the field guide",
    });
    expect(card).toHaveClass(...REPEATING_ITEM_CARD_CLASS.split(" "));
    expect(header?.lastElementChild).toBe(remove);
    expect(header).toHaveTextContent("Stoplight parrotfish");
    expect(remove).toHaveClass(...repeatingItemRemoveClass.split(" "));
    // Up and Down stay together, in the card's body.
    expect(header).not.toContainElement(
      screen.getByRole("button", { name: "Move Stoplight parrotfish earlier in the guide" }),
    );
  });

  it("captions the box with a label of its own, which does not wrap the box", () => {
    // A label wrapping caption and box stood in the row as one tall block of
    // text beside Add, and the probe flagged it `text-beside-control`.
    renderStaff(<FieldGuideEditor initialSlugs={[]} catalog={[]} />);
    const box = screen.getByRole("combobox", { name: copy.searchLabel });
    const caption = screen.getByText(copy.searchLabel);
    expect(caption.tagName).toBe("LABEL");
    expect(caption).toHaveAttribute("for", box.id);
    expect(caption).not.toContainElement(box);
    expect(box.closest("label")).toBeNull();
  });
});
