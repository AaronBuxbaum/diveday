// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { DeckFlow, type DeckPerson, DeckPersonChip, useDeckMutation } from "./DeckFlow";
import { deckCopy } from "./deck-copy";

/**
 * **The Deck as a crew member walks it**: which screen shows, who comes next,
 * what a receipt says, and what a recorder inside the Deck can tell it. A
 * person's record button here is a stand-in that talks to the Deck the way
 * every real recorder does, through `useDeckMutation`.
 */

afterEach(cleanup);
const copy = deckCopy(offlineManifestTranslator("en-US"));

type Receipt = { observedAt?: string; pending?: boolean; eventId?: string; evidenceId?: string };

/** A record button that reports a saved statement, and shows what the Deck hands it. */
function Recorder({ id, status, receipt }: { id: string; status: string; receipt?: Receipt }) {
  const deck = useDeckMutation();
  return (
    <>
      <button type="button" onClick={() => deck?.saved(id, status, receipt)}>
        Save {id} {status}
      </button>
      <button type="button" onClick={() => deck?.setBusy(true)}>
        Hold {id}
      </button>
      <button type="button" onClick={() => deck?.setDeviceNotice("This phone is almost full")}>
        Warn {id}
      </button>
      <output aria-label={`deck facts for ${id}`}>
        {`${deck?.observedAt ?? "-"}|${deck?.eventId ?? "-"}|${deck?.evidenceId ?? "-"}`}
      </output>
    </>
  );
}

function person(id: string, name: string, patch: Partial<DeckPerson> = {}): DeckPerson {
  return {
    id,
    name,
    role: "Guest",
    outstanding: true,
    record: <Recorder id={id} status="boarded" />,
    details: <p>{name} details</p>,
    ...patch,
  };
}

const maya = () => person("maya", "Maya Ruiz");
const jordan = () => person("jordan", "Jordan Lee");
const sam = () => person("sam", "Sam Ito");

function deck(
  people: DeckPerson[],
  props: Partial<Parameters<typeof DeckFlow>[0]> = {},
): ReturnType<typeof render> {
  return render(
    <DeckFlow
      people={people}
      copy={copy}
      checkpoint="After dive 1"
      progress="0 of 2"
      complete={false}
      timeZone="America/New_York"
      locale="en-US"
      details={<p>Boat reference</p>}
      {...props}
    />,
  );
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const shown = () => screen.queryByRole("heading", { level: 2 })?.textContent ?? null;
const screenOf = (container: HTMLElement) =>
  container.querySelector("[data-deck-screen]")?.getAttribute("data-deck-screen");

describe("the Deck's home screen", () => {
  it("opens on home, with every control free", () => {
    const { container } = deck([maya(), jordan()]);
    expect(screenOf(container)).toBe("home");
    expect(screen.getByRole("button", { name: copy.home })).toBeEnabled();
    expect(screen.getByRole("button", { name: copy.find })).toBeEnabled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says everyone is accounted for once the count is complete", () => {
    deck([maya()], { complete: true });
    expect(screen.getByRole("status")).toHaveTextContent(copy.complete);
  });

  it("puts a report ahead of the complete line, and leads with Review", () => {
    deck([maya(), person("jordan", "Jordan Lee", { attention: true })], { complete: true });
    expect(screen.queryByText(copy.complete)).toBeNull();
    expect(screen.getByRole("button", { name: copy.review })).toBeVisible();
    expect(screen.getByRole("button", { name: copy.attention })).toBeVisible();
  });

  it("offers no report on a quiet list", () => {
    deck([maya(), jordan()]);
    expect(screen.queryByRole("button", { name: copy.review })).toBeNull();
    expect(screen.queryByRole("button", { name: copy.attention })).toBeNull();
  });

  it("starts with the first person still to call", () => {
    deck([person("maya", "Maya Ruiz", { outstanding: false }), jordan()]);
    click(copy.start);
    expect(shown()).toBe("Jordan Lee");
  });

  it("starts with the first person when everyone is called", () => {
    deck([
      person("maya", "Maya Ruiz", { outstanding: false }),
      person("jordan", "Jordan Lee", { outstanding: false }),
    ]);
    click(copy.start);
    expect(shown()).toBe("Maya Ruiz");
  });

  it("cannot start on an empty list, and Find says nobody is on it", () => {
    deck([]);
    expect(screen.getByRole("button", { name: copy.start })).toBeDisabled();
    click(copy.find);
    expect(screen.getByText(copy.empty)).toBeVisible();
  });

  it("wraps the delivery line as a status, and only when there is one", () => {
    const { unmount } = deck([maya()], { delivery: <span>Saved on this device</span> });
    expect(screen.getByRole("status")).toHaveTextContent("Saved on this device");
    unmount();
    deck([maya()]);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("moving between people", () => {
  it("goes to the next person still to call, skipping those already called, and wraps", () => {
    deck([maya(), person("jordan", "Jordan Lee", { outstanding: false }), sam()]);
    click(copy.start);
    expect(shown()).toBe("Maya Ruiz");
    click(copy.later);
    expect(shown()).toBe("Sam Ito");
    click(copy.later);
    expect(shown()).toBe("Maya Ruiz");
  });

  it("goes on in list order when everyone is still to call", () => {
    deck([maya(), jordan(), sam(), person("ana", "Ana Cruz")]);
    click(copy.start);
    expect(shown()).toBe("Maya Ruiz");
    click(copy.later);
    expect(shown()).toBe("Jordan Lee");
    click(copy.later);
    expect(shown()).toBe("Sam Ito");
  });

  it("opens a person with their details closed", () => {
    deck([maya(), jordan()]);
    click(copy.start);
    expect(screen.queryByText("Maya Ruiz details")).toBeNull();
  });

  it("goes home when nobody else is left to call", () => {
    const { container } = deck([maya(), person("jordan", "Jordan Lee", { outstanding: false })]);
    click(copy.start);
    click(copy.later);
    expect(screenOf(container)).toBe("home");
    expect(shown()).toBeNull();
  });

  it("closes the last person's details when the next person opens", () => {
    deck([maya(), jordan()]);
    click(copy.start);
    click(copy.exception);
    expect(screen.getByText("Maya Ruiz details")).toBeVisible();
    click(copy.later);
    expect(shown()).toBe("Jordan Lee");
    expect(screen.queryByText("Jordan Lee details")).toBeNull();
  });

  it("leaves the person behind when Find opens", () => {
    deck([maya(), jordan()]);
    click(copy.start);
    click(copy.find);
    expect(shown()).toBeNull();
  });

  it("lists people in Find without calling the list empty", () => {
    deck([maya()]);
    click(copy.find);
    expect(screen.getByRole("button", { name: "Maya Ruiz" })).toBeVisible();
    expect(screen.queryByText(copy.empty)).toBeNull();
  });

  it("names two people who share a name by their role too", () => {
    deck([person("sam-guest", "Sam Lee"), person("sam-crew", "Sam Lee", { role: "Crew" }), maya()]);
    click(copy.find);
    expect(screen.getByRole("button", { name: "Sam Lee · Guest" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Sam Lee · Crew" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Maya Ruiz" })).toBeVisible();
  });

  it("shows a person's face when the Deck has one", () => {
    deck([person("maya", "Maya Ruiz", { photoPath: "/demo-staff/dana-reyes.webp" }), jordan()]);
    click(copy.start);
    expect(document.querySelector("#deck-flow img")).not.toBeNull();
    click(copy.later);
    expect(document.querySelector("#deck-flow img")).toBeNull();
    // No stand-in face either: the offline Deck carries no pictures.
    expect(screen.queryByText("JL")).toBeNull();
  });
});

describe("a needs-attention report", () => {
  it("lists the people needing attention and opens one with their details", () => {
    const { container } = deck([maya(), person("jordan", "Jordan Lee", { attention: true })]);
    click(copy.attention);
    expect(screenOf(container)).toBe("attention");
    // On the report already: no second way into it.
    expect(screen.queryByRole("button", { name: copy.attention })).toBeNull();
    expect(screen.queryByRole("button", { name: "Maya Ruiz" })).toBeNull();
    click("Jordan Lee");
    expect(shown()).toBe("Jordan Lee");
    expect(screen.getByText("Jordan Lee details")).toBeVisible();
  });

  it("is a report when only one of several people needs attention", () => {
    deck([maya(), jordan(), person("sam", "Sam Ito", { attention: true })]);
    expect(screen.getByRole("button", { name: copy.attention })).toBeVisible();
  });

  it("opens a named chip's person with their details from inside the Deck", () => {
    deck([maya(), jordan()], {
      attention: (
        <>
          <DeckPersonChip id="jordan" label="Jordan Lee is missing" className="" />
          <DeckPersonChip id="nobody" label="Someone not on this list" className="" />
        </>
      ),
    });
    click(copy.review);
    click("Someone not on this list");
    expect(shown()).toBeNull();
    click("Jordan Lee is missing");
    expect(shown()).toBe("Jordan Lee");
    expect(screen.getByText("Jordan Lee details")).toBeVisible();
  });

  it("draws a chip as words alone outside a Deck", () => {
    render(<DeckPersonChip id="jordan" label="Jordan Lee" className="" />);
    expect(screen.getByText("Jordan Lee")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("what a recorder tells the Deck", () => {
  function saveFor(people: DeckPerson[], props: Partial<Parameters<typeof DeckFlow>[0]> = {}) {
    const result = deck(people, props);
    click(copy.start);
    return result;
  }
  const withSaving = (status: string, receipt?: Receipt, patch: Partial<DeckPerson> = {}) =>
    person("maya", "Maya Ruiz", {
      record: <Recorder id="maya" status={status} receipt={receipt} />,
      ...patch,
    });

  it("says aboard on a boarded receipt", () => {
    saveFor([withSaving("boarded"), jordan()]);
    click("Save maya boarded");
    expect(screen.getByRole("status")).toHaveTextContent(copy.savedAboard);
  });

  it("says not back aboard after a dive, and staying ashore at the dock", () => {
    const { unmount } = saveFor([withSaving("not_boarded"), jordan()]);
    click("Save maya not_boarded");
    expect(screen.getByRole("status")).toHaveTextContent(copy.savedMissing);
    unmount();
    saveFor([withSaving("not_boarded"), jordan()], { isDeparture: true });
    click("Save maya not_boarded");
    expect(screen.getByRole("status")).toHaveTextContent(copy.savedAshore);
  });

  it("stays on the person, details closed, when a mark is taken back", () => {
    const { container } = saveFor([withSaving("cleared"), jordan()]);
    click(copy.exception);
    click("Save maya cleared");
    expect(screenOf(container)).toBe("person");
    expect(shown()).toBe("Maya Ruiz");
    expect(screen.queryByText("Maya Ruiz details")).toBeNull();
  });

  it("closes the details on a receipt", () => {
    saveFor([withSaving("boarded"), jordan()]);
    click(copy.exception);
    click("Save maya boarded");
    expect(screen.queryByText("Maya Ruiz details")).toBeNull();
  });

  it("ignores a saved statement about someone not on this list", () => {
    const { container } = saveFor([
      person("maya", "Maya Ruiz", { record: <Recorder id="ghost" status="boarded" /> }),
      jordan(),
    ]);
    click("Save ghost boarded");
    expect(screenOf(container)).toBe("person");
    expect(shown()).toBe("Maya Ruiz");
  });

  it("says a receipt waits for signal only while it does", () => {
    const { unmount } = saveFor([withSaving("boarded", { pending: true }), jordan()]);
    click("Save maya boarded");
    expect(screen.getByText(copy.pendingReceipt)).toBeVisible();
    unmount();
    saveFor([withSaving("boarded", { pending: false }), jordan()]);
    click("Save maya boarded");
    expect(screen.queryByText(copy.pendingReceipt)).toBeNull();
  });

  it("reads waiting from the person once their projection carries the saved event", () => {
    saveFor([
      withSaving(
        "boarded",
        { pending: true, eventId: "event-1" },
        { eventId: "event-1", pending: false },
      ),
      jordan(),
    ]);
    click("Save maya boarded");
    expect(screen.queryByText(copy.pendingReceipt)).toBeNull();
  });

  it("names the receipt's own observation time", () => {
    saveFor([withSaving("boarded", { observedAt: "2026-08-01T13:05:00.000Z" }), jordan()]);
    click("Save maya boarded");
    expect(document.querySelector('time[datetime="2026-08-01T13:05:00.000Z"]')).not.toBeNull();
  });

  it("borrows the person's observed line only for the same saved event", () => {
    const { unmount } = saveFor([
      withSaving(
        "boarded",
        { eventId: "event-1" },
        { eventId: "event-1", observed: "Seen at 9:05" },
      ),
      jordan(),
    ]);
    click("Save maya boarded");
    expect(screen.getByText("Seen at 9:05")).toBeVisible();
    unmount();
    saveFor([
      withSaving(
        "boarded",
        { eventId: "event-2" },
        { eventId: "event-1", observed: "Seen at 9:05" },
      ),
      jordan(),
    ]);
    click("Save maya boarded");
    expect(screen.queryByText("Seen at 9:05")).toBeNull();
  });

  it("hands the saved event back only while its person is open", () => {
    saveFor([withSaving("boarded", { eventId: "event-1", evidenceId: "evidence-1" }), jordan()]);
    click("Save maya boarded");
    click(copy.next);
    expect(shown()).toBe("Jordan Lee");
    expect(screen.getByRole("status", { name: "deck facts for jordan" })).toHaveTextContent(
      "-|-|-",
    );
    click(copy.find);
    click("Maya Ruiz");
    expect(screen.getByRole("status", { name: "deck facts for maya" })).toHaveTextContent(
      "-|event-1|evidence-1",
    );
  });

  it("holds every control while a recorder is saving", () => {
    saveFor([maya(), jordan()]);
    click("Hold maya");
    expect(screen.getByRole("button", { name: copy.home })).toBeDisabled();
    expect(screen.getByRole("button", { name: copy.find })).toBeDisabled();
    expect(screen.getByRole("button", { name: copy.later })).toBeDisabled();
  });

  it("shows a device warning that opens the boat's details", () => {
    saveFor([maya(), jordan()]);
    const details = screen.getByText(copy.details, { selector: "summary" }).closest("details");
    expect(details?.open).toBe(false);
    click("Warn maya");
    click("This phone is almost full");
    expect(details?.open).toBe(true);
  });
});

describe("an observation time", () => {
  function setObservation(value: string) {
    fireEvent.click(screen.getByText(copy.details, { selector: "summary" }));
    const field = screen.getByLabelText(`${copy.observe} · America/New_York`);
    act(() => {
      fireEvent.change(field, { target: { value } });
    });
  }

  it("is handed to the recorder as the instant it names in the shop's zone", () => {
    deck([maya(), jordan()]);
    click(copy.start);
    setObservation("2026-08-01T09:05");
    expect(screen.getByText(`${copy.observe}: 2026-08-01 09:05 · America/New_York`)).toBeVisible();
    expect(screen.getByRole("status", { name: "deck facts for maya" })).toHaveTextContent(
      "2026-08-01T13:05:00.000Z|-|-",
    );
  });

  it("says no observation time until one is set", () => {
    deck([maya(), jordan()]);
    click(copy.start);
    expect(screen.queryByText(new RegExp(`^${copy.observe}:`))).toBeNull();
  });

  it("goes back to now", () => {
    deck([maya(), jordan()]);
    click(copy.start);
    setObservation("2026-08-01T09:05");
    click(copy.now);
    expect(screen.queryByText(/2026-08-01 09:05/)).toBeNull();
    expect(screen.getByRole("status", { name: "deck facts for maya" })).toHaveTextContent("-|-|-");
  });
});
