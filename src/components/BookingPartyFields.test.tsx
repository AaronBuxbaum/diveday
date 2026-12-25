// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SMS_CONSENT_ONCE_FILLED } from "@/components/SmsConsentNote";
import { SEGMENT_CORNER, segmentedTrackClass } from "@/components/ui/segmented";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { diverTranslator } from "@/i18n/messages";
import { RETURNING_DIVER_MEMORY_MS, saveReturningDiver } from "@/lib/bookings/returning-diver";
import { loadReturningDiver } from "@/lib/bookings/returning-diver.test-support";
import { nowDate } from "@/lib/time/clock";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";
import { renderDiver } from "@/test/intl";
import { instance } from "@/test/narrow";
import { BookingPartyFields } from "./BookingPartyFields";

const diver = diverTranslator("en-US");

const getTrustedServerTime = vi.fn(async () => nowDate().getTime());

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("BookingPartyFields", () => {
  it("requires the organizer name but lets companions name themselves later", () => {
    renderDiver(<BookingPartyFields maxPartySize={3} />);
    fireEvent.click(screen.getByRole("radio", { name: "3 people" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toBeRequired();
    expect(screen.getByRole("textbox", { name: "Diver 2 name" })).not.toBeRequired();
    expect(screen.getByRole("textbox", { name: "Diver 2 name" })).toHaveAttribute(
      "placeholder",
      "Guest 2",
    );
  });

  it("keeps the party size after a booking the shop could not take", async () => {
    const sent: FormDataEntryValue[] = [];
    renderDiver(
      <form
        noValidate
        action={async (form) => {
          sent.push(...form.getAll("partySize"));
        }}
      >
        <BookingPartyFields maxPartySize={3} />
        <button type="submit">Book</button>
      </form>,
    );
    fireEvent.click(screen.getByRole("radio", { name: "3 people" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Book" })));
    expect(screen.getByRole("radio", { name: "3 people" })).toBeChecked();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Book" })));
    expect(sent).toEqual(["3", "3"]);
  });

  it("scopes name/email autofill per diver rather than turning it off (task 22)", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} />);

    fireEvent.click(screen.getByRole("radio", { name: "2 people" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /use the main contact’s email/i }));
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute("autocomplete", "name");
    expect(screen.getByRole("textbox", { name: "Diver 2 name" })).toHaveAttribute(
      "autocomplete",
      "section-diver1 name",
    );
    expect(screen.getByRole("textbox", { name: "Email" })).toHaveAttribute("autocomplete", "email");
    expect(screen.getByRole("textbox", { name: "Diver 2 email" })).toHaveAttribute(
      "autocomplete",
      "section-diver1 email",
    );
  });

  it("uses the main contact's email for a non-lead diver until it is unticked (task 21)", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} />);
    fireEvent.click(screen.getByRole("radio", { name: "2 people" }));

    const box = screen.getByRole("checkbox", { name: /use the main contact’s email/i });
    expect(box).toBeChecked();
    expect(screen.queryByRole("textbox", { name: "Diver 2 email" })).not.toBeInTheDocument();

    fireEvent.click(box);
    expect(screen.getByRole("textbox", { name: "Diver 2 email" })).toBeRequired();

    fireEvent.click(box);
    expect(screen.queryByRole("textbox", { name: "Diver 2 email" })).not.toBeInTheDocument();
  });

  it("asks each member 'Under 18', posts it per seat and says what it means once ticked", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} />);
    fireEvent.click(screen.getByRole("radio", { name: "2 people" }));
    const boxes = screen.getAllByRole("checkbox", { name: /^Under 18/ });
    expect(boxes.map((box) => box.getAttribute("name"))).toEqual(["minor-0", "minor-1"]);
    expect(screen.queryByText(diver("party.under18Hint"))).toBeNull();

    fireEvent.click(instance(boxes[1], HTMLElement));
    expect(boxes[1]).toBeChecked();
    expect(boxes[0]).not.toBeChecked();
    expect(screen.getByText(diver("party.under18Hint"))).toBeInTheDocument();
  });

  it("asks 'Under 18' last in each diver's block, after the email box", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} />);
    fireEvent.click(screen.getByRole("radio", { name: "2 people" }));
    const under18 = instance(
      screen.getAllByRole("checkbox", { name: /^Under 18/ })[1],
      HTMLElement,
    );
    const leadEmail = screen.getByRole("checkbox", { name: /use the main contact’s email/i });
    expect(
      leadEmail.compareDocumentPosition(under18) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("asks nothing about anybody's diving", () => {
    // The per-diver certification question lived here between 2026-08-20 and
    // 2026-08-27; `/ready/<token>` asks the diver whose booking it is instead
    // (ADR 20260820-attested-at-booking-verified-at-boarding, amended). The
    // party editor collects names, addresses and one phone number.
    renderDiver(<BookingPartyFields maxPartySize={3} />);
    fireEvent.click(screen.getByRole("radio", { name: "3 people" }));
    expect(document.querySelector('select[name^="certificationLevel"]')).toBeNull();
    expect(document.querySelector('[name^="certificationAgency"]')).toBeNull();
    expect(document.querySelector('[name^="certificationNumber"]')).toBeNull();
  });

  it("shows the big-group escape hatch once the party cap is below the maximum (task 24)", () => {
    renderDiver(<BookingPartyFields maxPartySize={3} />);
    expect(screen.queryByText("Bringing more than 3? Contact the shop.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "3 people" }));
    expect(screen.getByText("Bringing more than 3? Contact the shop.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "2 people" }));
    expect(screen.queryByText("Bringing more than 3? Contact the shop.")).not.toBeInTheDocument();
    // The address and number stand once in the page's "Questions?" line and
    // once in the footer, not a third time here.
    expect(screen.queryByRole("link", { name: /contact the shop/i })).toBeNull();
  });

  it("hides the big-group escape hatch when the full party size is still selectable", () => {
    // Against the constant, not a literal: the cap moved from 6 to 20 once
    // `createBookingParty`'s cost was measured, and a test that
    // hard-codes it stops testing the thing it names the moment it moves again.
    renderDiver(<BookingPartyFields maxPartySize={MAX_PUBLIC_PARTY_SIZE} />);
    expect(screen.queryByText(/bringing more than/i)).not.toBeInTheDocument();
  });

  it("renders a name and email box for every seat the diver picked", async () => {
    // The regression this exists for: `diverSlots` was a six-name tuple, so
    // raising MAX_PUBLIC_PARTY_SIZE silently left the *form* capped at six
    // while the select offered twenty. A party of nine rendered six fieldsets
    // and submitted three blank names for boxes nobody was shown — and the
    // validator, which loops the submitted size, would point at fields that do
    // not exist. Asserted at the cap, since that is where a fixed-length list
    // would fail.
    renderDiver(<BookingPartyFields maxPartySize={MAX_PUBLIC_PARTY_SIZE} />);
    fireEvent.change(screen.getByRole("combobox", { name: /people/i }), {
      target: { value: String(MAX_PUBLIC_PARTY_SIZE) },
    });
    expect(document.querySelectorAll('input[name^="fullName-"]')).toHaveLength(
      MAX_PUBLIC_PARTY_SIZE,
    );
    expect(
      document.querySelector(`input[name="fullName-${MAX_PUBLIC_PARTY_SIZE - 1}"]`),
    ).not.toBeNull();
  });

  it("offers every seat up to the measured cap when the boat has room", () => {
    renderDiver(<BookingPartyFields maxPartySize={MAX_PUBLIC_PARTY_SIZE} />);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(MAX_PUBLIC_PARTY_SIZE);
    // A dive club of nine and a family of eight are the cases the old cap of
    // six turned into two unrelated parties.
    expect(options.at(-1)).toHaveTextContent(String(MAX_PUBLIC_PARTY_SIZE));
  });
});

/**
 * **One caption, one gap** (docs/design/pixel-craft.md, class 12). The
 * booking card's group captions were drawn three ways, and "Your details" was
 * the muted one, with nothing between it and the "Name" label under it: its
 * line box ended on the label's (site-briefing at 1280). It takes the party
 * count's caption as it is, in foreground ink, and the same 8px to what it
 * captions that the count's track keeps (`mt-2`) — whatever comes first under
 * it, the "Name" label or a remembered diver's "Booking as …" line.
 */
describe("BookingPartyFields — the group captions", () => {
  it("captions the lead's details exactly as it captions the party count, 8px above the fields", () => {
    renderDiver(<BookingPartyFields maxPartySize={4} />);
    const countCaption = screen.getByText("People");
    const detailsCaption = screen.getByText("Your details");
    expect(detailsCaption.tagName).toBe("LEGEND");
    expect(detailsCaption.className.split(" ").sort()).toEqual(
      countCaption.className.split(" ").sort(),
    );
    // The 8px lives on the body after the legend, as ChoiceFieldset's does: a
    // legend carries no margin of its own (form.test.tsx's sweep, K-72).
    expect(detailsCaption.nextElementSibling).toHaveClass("mt-2");
    expect(detailsCaption).not.toHaveClass("text-muted");
    expect(countCaption).toHaveClass("text-sm", "font-semibold");
  });

  /**
   * The line kept a `-mt-1` from before the caption had a gap, which then
   * cancelled half of it: 8 − 4 left 4px. The caption's gap is the one gap.
   */
  it("keeps a remembered diver's line the caption's 8px under it, with no margin pulling it up", async () => {
    saveReturningDiver(
      "blue-mantis",
      { fullName: "Marco Rossi", email: "marco@example.com" },
      nowDate().getTime() + RETURNING_DIVER_MEMORY_MS,
    );
    try {
      renderDiver(
        <BookingPartyFields
          maxPartySize={4}
          rememberForShop="blue-mantis"
          getTrustedServerTime={getTrustedServerTime}
        />,
      );
      await waitFor(() => expect(screen.getByRole("button", { name: "Not you?" })).toBeVisible());
      const clearButton = screen.getByRole("button", { name: "Not you?" });
      const line = clearButton.closest("p");
      expect(line).toHaveTextContent("Booking as Marco Rossi");
      expect(clearButton).toHaveClass(
        "relative",
        "text-base",
        "before:absolute",
        "before:min-h-11",
      );
      expect(clearButton).not.toHaveClass("min-h-11");
      expect(screen.getByText("Your details").nextElementSibling).toHaveClass("mt-2");
      expect(line?.parentElement).toBe(screen.getByText("Your details").nextElementSibling);
      expect(line?.className.split(" ").filter((name) => /^-?m[ty]-/.test(name))).toEqual([]);
    } finally {
      localStorage.clear();
    }
  });

  it("reports when the browser cannot persist its clear marker", async () => {
    saveReturningDiver(
      "blue-mantis",
      { fullName: "Marco Rossi", email: "marco@example.com" },
      nowDate().getTime() + RETURNING_DIVER_MEMORY_MS,
    );
    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === "diveday:returning-diver:clear:v2:blue-mantis") {
        throw new Error("quota exceeded");
      }
      return originalSetItem.call(this, key, value);
    });
    renderDiver(
      <BookingPartyFields
        maxPartySize={4}
        rememberForShop="blue-mantis"
        getTrustedServerTime={getTrustedServerTime}
      />,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Not you?" })).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: "Not you?" }));

    expect(screen.getByRole("status")).toHaveTextContent(diver("party.rememberClearUnconfirmed"));
    expect(loadReturningDiver("blue-mantis")).toBeNull();
  });
});

/**
 * **An address is read whole** (docs/design/pixel-craft.md, class 8). Name
 * and Email stood side by side in a 478px card body, so the Email box was
 * 231px and a prefilled 35-character address was cut at its right padding
 * (booking-known-diver at 1280). Each diver's boxes take the card's width, one
 * under the other, as Phone already did.
 */
describe("BookingPartyFields — a diver's boxes", () => {
  it("gives every box its own row, so a long address is never cut", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} leadPhone />);
    fireEvent.click(screen.getByRole("radio", { name: "2 people" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /use the main contact’s email/i }));
    for (const name of ["Email", "Diver 2 email"]) {
      const grid = screen.getByRole("textbox", { name }).closest(".grid-cols-1");
      expect(grid).not.toBeNull();
      expect(grid?.className).not.toMatch(/grid-cols-[2-9]/);
    }
    // Nothing is left spanning columns that no longer exist.
    expect(document.querySelector('[class*="col-span-2"]')).toBeNull();
  });
});

/**
 * The party count is a **segmented row up to six, a `<select>` above it** (ADR
 * 20260827-the-divers-thread, decision 2). `MAX_PUBLIC_PARTY_SIZE` is 20 and a
 * twenty-segment track fits no phone, so the fallback is not a nicety — it is
 * the reason the rule has a number in it at all.
 *
 * Both shapes answer to one accessible name and carry one hydration flag,
 * which is what lets anything reading this form — a spec included — ask for
 * "People" without first working out how many seats are left.
 */
describe("BookingPartyFields — the party-count control", () => {
  it("renders a segmented row of radios, and no select, for a party of six or fewer", () => {
    renderDiver(<BookingPartyFields maxPartySize={6} />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(6);
    expect(screen.getByRole("radio", { name: "1 person" })).toBeChecked();
  });

  it("submits the chosen count under the name the booking action parses", () => {
    renderDiver(<BookingPartyFields maxPartySize={4} />);
    const three = screen.getByRole("radio", { name: "3 people" });
    expect(three).toHaveAttribute("name", "partySize");
    fireEvent.click(three);
    expect(three).toBeChecked();
    expect(document.querySelectorAll('input[name^="fullName-"]')).toHaveLength(3);
  });

  it("falls back to the select once the boat has room for more than six", () => {
    renderDiver(<BookingPartyFields maxPartySize={7} />);
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.getByRole("combobox", { name: /people/i })).toBeInTheDocument();
  });

  it("names itself and reports hydration in both shapes", () => {
    const { unmount } = renderDiver(<BookingPartyFields maxPartySize={5} />);
    expect(screen.getByLabelText("People")).toHaveAttribute("data-hydrated");
    unmount();
    renderDiver(<BookingPartyFields maxPartySize={MAX_PUBLIC_PARTY_SIZE} />);
    expect(screen.getByLabelText("People")).toHaveAttribute("data-hydrated");
  });

  /**
   * The segmented grammar's track and corner, taken from the one recipe rather
   * than copied from it. The copy had kept `rounded-lg` segments 5px inside a
   * 12px track, where they nest at 7px — the probe's `nested-corners` flag on
   * the selected count, on the booking, profile and site-briefing captures.
   */
  it("draws its track and segments from the segmented recipe, nested in its corner", () => {
    renderDiver(<BookingPartyFields maxPartySize={4} />);
    const group = screen.getByRole("radiogroup", { name: "People" });
    for (const token of segmentedTrackClass.split(" ")) expect(group).toHaveClass(token);
    for (const radio of screen.getAllByRole("radio")) {
      const segment = radio.closest("label");
      expect(segment).toHaveClass(SEGMENT_CORNER);
      expect(segment).not.toHaveClass("rounded-lg");
    }
  });

  /**
   * The radio is `sr-only`, so keyboard focus is invisible unless its label
   * draws it. The label takes the global ring's utility on `:focus-visible`
   * within it, never a hand-drawn outline.
   */
  it("draws keyboard focus on each segment with the global ring", () => {
    renderDiver(<BookingPartyFields maxPartySize={4} />);
    for (const radio of screen.getAllByRole("radio")) {
      const segment = radio.closest("label");
      expect(segment).toHaveClass("has-[:focus-visible]:focus-ring");
      expect(segment?.className).not.toMatch(/outline-/);
    }
  });
});

/**
 * **The SMS consent arrives with the number**.
 * The paragraph's words never change (H-20260724-channel-sends-booking-waiver) and are always in the server
 * HTML, so a form posted before hydration, or with scripts off, carried them;
 * CSS hides them while the box is empty (`:placeholder-shown`), so they show
 * the moment a number is in the box, however it got there.
 */
describe("BookingPartyFields — SMS consent", () => {
  const consent = /you agree to texts from DiveDay/i;
  const markup = (ui: ReactElement) =>
    renderToStaticMarkup(
      <DiverIntlProvider
        locale="en-US"
        timeZone="America/New_York"
        namespaces={["party", "common"]}
      >
        {ui}
      </DiverIntlProvider>,
    );

  it("puts the consent's words in the server HTML with no number typed", () => {
    expect(markup(<BookingPartyFields maxPartySize={2} leadPhone />)).toMatch(consent);
  });

  it("hides them by CSS while the phone box is empty, never by leaving them out", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} leadPhone />);
    const phone = screen.getByRole("textbox", { name: /phone/i });
    expect(phone).toHaveAttribute("placeholder", " ");
    const note = screen.getByText(consent).closest("[id$='-description']");
    // A sibling of the input inside the Field that carries the CSS reveal.
    expect(note?.previousElementSibling).toBe(phone);
    expect(note?.parentElement?.parentElement).toHaveClass(SMS_CONSENT_ONCE_FILLED);
    expect(phone.getAttribute("aria-describedby")).toContain(note?.id);
    fireEvent.change(phone, { target: { value: "+1 305 555 0142" } });
    expect(screen.getByText(consent)).toBeInTheDocument();
  });
});

it("links a larger group to the trip-prefilled request", () => {
  renderDiver(
    <BookingPartyFields
      maxPartySize={3}
      groupRequestHref="/s/reef?groupTrip=Reef#request-a-date"
    />,
  );
  fireEvent.click(screen.getByRole("radio", { name: "3 people" }));
  expect(
    screen.getByRole("link", { name: "Bringing more than 3? Ask about a group trip." }),
  ).toHaveAttribute("href", "/s/reef?groupTrip=Reef#request-a-date");
});

describe("the booking people stepper", () => {
  it("submits each bounded count and preserves names when the party shrinks and grows", () => {
    renderDiver(<BookingPartyFields maxPartySize={12} countControl="stepper" />);
    const fewer = screen.getByRole("button", { name: diver("party.fewerPeople") });
    const more = screen.getByRole("button", { name: diver("party.morePeople") });
    expect(fewer).toBeDisabled();
    fireEvent.click(more);
    fireEvent.change(screen.getByRole("textbox", { name: "Diver 2 name" }), {
      target: { value: "Maya" },
    });
    expect(document.querySelector('input[name="partySize"]')).toHaveValue("2");
    fireEvent.click(fewer);
    fireEvent.click(more);
    expect(screen.getByRole("textbox", { name: "Diver 2 name" })).toHaveValue("Maya");
    for (let count = 2; count < 12; count += 1) fireEvent.click(more);
    expect(more).toBeDisabled();
    expect(document.querySelector('input[name="partySize"]')).toHaveValue("12");
  });

  it("keeps both controls disabled when one seat remains", () => {
    renderDiver(<BookingPartyFields maxPartySize={1} countControl="stepper" />);
    expect(screen.getByRole("button", { name: diver("party.fewerPeople") })).toBeDisabled();
    expect(screen.getByRole("button", { name: diver("party.morePeople") })).toBeDisabled();
  });
});

it("starts with the requested party and clamps it to the seats actually available", () => {
  renderDiver(<BookingPartyFields maxPartySize={2} initialSize={4} countControl="stepper" />);
  expect(screen.getByRole("status")).toHaveTextContent("2 people");
  expect(screen.getByRole("textbox", { name: "Diver 2 name" })).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Diver 3 name" })).not.toBeInTheDocument();
});

describe("the age beside Under 18 (issue #4897)", () => {
  const reefBoat = { deepestSiteMeters: 14, depthUnit: "feet" as const };
  const wreckBoat = { deepestSiteMeters: 37, depthUnit: "feet" as const };

  function tickUnder18() {
    fireEvent.click(screen.getByRole("checkbox", { name: /under 18/i }));
  }
  function typeAge(age: string) {
    fireEvent.change(screen.getByRole("textbox", { name: /^age/i }), { target: { value: age } });
  }

  it("asks the age only once Under 18 is ticked, and never on an adult's seat", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} junior={reefBoat} />);
    expect(screen.queryByRole("textbox", { name: /^age/i })).toBeNull();
    tickUnder18();
    const field = screen.getByRole("textbox", { name: /^age/i });
    expect(field).toHaveAttribute("name", "age-0");
    expect(field).not.toBeRequired();
    expect(screen.getByText(diver("party.under18Hint"))).toBeInTheDocument();
  });

  it("asks nothing more on a course, which states its own rule", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} />);
    tickUnder18();
    expect(screen.queryByRole("textbox", { name: /^age/i })).toBeNull();
  });

  it("states the rule for 10, 12 and 15", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} junior={reefBoat} />);
    tickUnder18();
    typeAge("10");
    expect(
      screen.getByText(
        "At 10, a junior diver with an Open Water card dives to a maximum of 40 feet, with a dive professional or a certified parent or guardian. Your card’s agency may set its own limits.",
      ),
    ).toBeInTheDocument();
    typeAge("12");
    expect(
      screen.getByText(
        "At 12, a junior diver with an Open Water card dives to a maximum of 60 feet, with a certified adult. Your card’s agency may set its own limits.",
      ),
    ).toBeInTheDocument();
    typeAge("15");
    expect(screen.queryByText(/junior diver with an Open Water card/)).toBeNull();
  });

  it("adds the calm second sentence only when a planned site goes deeper", () => {
    const { unmount } = renderDiver(<BookingPartyFields maxPartySize={2} junior={reefBoat} />);
    tickUnder18();
    typeAge("12");
    expect(screen.queryByText(/go deeper than this limit/)).toBeNull();
    unmount();
    renderDiver(<BookingPartyFields maxPartySize={2} junior={wreckBoat} />);
    tickUnder18();
    typeAge("12");
    expect(screen.getByText(diver("party.juniorDeeperSites"))).toBeInTheDocument();
  });

  it("says the shop will be in touch under the minimum age, and refuses nothing", () => {
    renderDiver(<BookingPartyFields maxPartySize={2} junior={reefBoat} />);
    tickUnder18();
    typeAge("8");
    expect(screen.getByText(/The shop will be in touch/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^age/i })).toBeValid();
  });

  it("keeps a kind of seat chosen before the page was ready", async () => {
    const onTypesChange = vi.fn();
    const form = (
      <DiverIntlProvider
        locale="en-US"
        timeZone="America/New_York"
        namespaces={["party", "participants"]}
      >
        <BookingPartyFields
          maxPartySize={1}
          onTypesChange={onTypesChange}
          participantChoices={[
            { type: "diver", label: "Diving" },
            { type: "snorkeler", label: "Snorkeling" },
          ]}
        />
      </DiverIntlProvider>
    );
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = renderToString(form);
    const joiningAs = () => screen.getByRole("combobox", { name: /joining as/i });
    fireEvent.change(joiningAs(), { target: { value: "snorkeler" } });
    const root = await act(async () => hydrateRoot(container, form));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Pat" } });
    expect(joiningAs()).toHaveValue("snorkeler");
    expect(onTypesChange).toHaveBeenLastCalledWith(["snorkeler"]);
    await act(async () => root.unmount());
    container.remove();
  });

  describe("by kind of seat", () => {
    const choices = [
      { type: "diver" as const, label: "Diver" },
      { type: "snorkeler" as const, label: "Snorkeler" },
      { type: "rider" as const, label: "Rider" },
    ];
    function setKind(kind: string) {
      fireEvent.change(screen.getByRole("combobox", { name: /joining as/i }), {
        target: { value: kind },
      });
    }
    function render() {
      renderDiver(
        <BookingPartyFields maxPartySize={2} junior={wreckBoat} participantChoices={choices} />,
      );
      tickUnder18();
    }

    it("keeps the Age field for a snorkeler or rider but says nothing about depth", () => {
      for (const kind of ["snorkeler", "rider"]) {
        render();
        setKind(kind);
        typeAge("12");
        expect(screen.getByRole("textbox", { name: /^age/i })).toBeInTheDocument();
        expect(screen.queryByText(/junior diver with an Open Water card/)).toBeNull();
        expect(screen.queryByText(/go deeper than this limit/)).toBeNull();
        cleanup();
      }
    });

    it("still states the rule for a diver seat", () => {
      render();
      setKind("diver");
      typeAge("12");
      expect(screen.getByText(/maximum of 60 feet/)).toBeInTheDocument();
    });

    it("shows the under-10 line for a rider too", () => {
      render();
      setKind("rider");
      typeAge("7");
      expect(
        screen.getByText(
          "Junior diver certification starts at age 10. The shop will be in touch about what this child can do on this trip.",
        ),
      ).toBeInTheDocument();
    });
  });

  it("shows metric limits in a metric shop", () => {
    renderDiver(
      <BookingPartyFields
        maxPartySize={2}
        junior={{ deepestSiteMeters: 14, depthUnit: "meters" }}
      />,
    );
    tickUnder18();
    typeAge("12");
    expect(screen.getByText(/maximum of 18 meters/)).toBeInTheDocument();
  });
});
