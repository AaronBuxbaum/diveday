// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  REPEATING_ITEM_CARD_CLASS,
  repeatingItemAddClass,
  repeatingItemRemoveClass,
} from "@/components/editor/RepeatingItemCard";
import { staffTranslator } from "@/i18n/staff-messages";
import { mustExist } from "@/lib/platform/must-exist";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { DayByDayEditor } from "./DayByDayEditor";
import { FaqEditor } from "./FaqEditor";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const CARD = REPEATING_ITEM_CARD_CLASS.split(" ");
const REMOVE = repeatingItemRemoveClass.split(" ");
const ADD = repeatingItemAddClass.split(" ");

/** The card a control sits in, and that card's header row. */
function cardOf(control: HTMLElement) {
  const card = control.closest(`.${CARD.join(".")}`);
  if (!card) return { card: null, header: null };
  const header = instance(card.firstElementChild, HTMLElement);
  return { card: instance(card, HTMLElement), header };
}

/** **The course editor's days and questions are one card**. */
describe("the course editor's repeating items", () => {
  it("draws a day on the repeating-item card, its title and Remove in the header", () => {
    renderStaff(
      <DayByDayEditor initialDays={[{ title: "Pool day", items: [] }]} storageKey="test-days" />,
    );
    const remove = screen.getByRole("button", { name: staff("courses.dayByDay.removeDay") });
    const { card, header } = cardOf(remove);
    expect(card).not.toBeNull();
    expect(header?.lastElementChild).toBe(remove);
    expect(
      within(mustExist(header ?? undefined, "the card header")).getByRole("heading", {
        name: "Day 1",
      }),
    ).toBeTruthy();
    expect(remove).toHaveClass(...REMOVE);
    expect(card).toContainElement(screen.getByRole("textbox", { name: "Day 1 title" }));
    expect(screen.getByRole("button", { name: staff("courses.dayByDay.addDay") })).toHaveClass(
      ...ADD,
    );
  });

  it("draws a question on the same card, its Remove in the header rather than at its foot", () => {
    renderStaff(
      <FaqEditor
        initialFaqs={[{ question: "Is gear included?", answer: "Yes." }]}
        storageKey="test-faqs"
      />,
    );
    const remove = screen.getByRole("button", { name: "Remove question 1" });
    const { card, header } = cardOf(remove);
    expect(card).not.toBeNull();
    expect(header?.lastElementChild).toBe(remove);
    expect(remove).toHaveClass(...REMOVE);
    const question = screen.getByRole("textbox", { name: "Question 1" });
    expect(card).toContainElement(question);
    expect(header).not.toContainElement(question);
    // One field gap: `FieldGrid`'s own, as on the day cards.
    expect(card?.querySelector(".gap-y-3")).toBeNull();
    expect(screen.getByRole("button", { name: "Add a question" })).toHaveClass(...ADD);
  });
});

it("round-trips each explicitly authored day place in the course editor", () => {
  const { container } = renderStaff(
    <DayByDayEditor
      initialDays={[{ title: "Pool day", items: [], meetingPlace: "Shop pool" }]}
      storageKey="test-places"
    />,
  );
  const place = screen.getByRole("textbox", { name: /^Day 1 meeting place/ });
  expect(place).toHaveValue("Shop pool");
  fireEvent.change(place, { target: { value: "Training pool entrance" } });
  expect(
    JSON.parse(
      instance(container.querySelector('[name="scheduleDaysJson"]'), HTMLInputElement).value,
    )[0].meetingPlace,
  ).toBe("Training pool entrance");
});
