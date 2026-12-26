// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { openPastTheHold } from "@/test/deck-hold";
import { serverMarkup, wake } from "@/test/server-markup";
import { DeckFlow, type DeckPerson, DeckPersonChip, useDeckMutation } from "./DeckFlow";

/**
 * **The Deck as a crew member walks it**: which screen shows, who comes next,
 * what a receipt says, and what a recorder inside the Deck can tell it. A
 * person's record button here is a stand-in that talks to the Deck the way
 * every real recorder does, through `useDeckMutation`.
 */

afterEach(cleanup);
const t = offlineManifestTranslator("en-US");

type Receipt = { observedAt?: string; pending?: boolean; eventId?: string };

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
        {`${deck?.observedAt ?? "-"}|${deck?.eventId ?? "-"}`}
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
      t={t}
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
    expect(screen.getByRole("button", { name: t("manifest.deck.home") })).toBeEnabled();
    expect(screen.getByRole("button", { name: t("manifest.deck.find") })).toBeEnabled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says everyone is accounted for once the count is complete", () => {
    deck([maya()], { complete: true });
    expect(screen.getByRole("status")).toHaveTextContent(t("manifest.deck.complete"));
  });

  it("puts a report ahead of the complete line, and leads with Review", () => {
    deck([maya(), person("jordan", "Jordan Lee", { attention: true })], { complete: true });
    expect(screen.queryByText(t("manifest.deck.complete"))).toBeNull();
    const review = screen.getByRole("button", { name: t("manifest.deck.review") });
    const start = screen.getByRole("button", { name: t("manifest.deck.start") });
    expect(review).toBeVisible();
    expect(start.className).not.toBe(review.className);
    const lead = review.className;
    cleanup();
    deck([maya()]);
    expect(screen.getByRole("button", { name: t("manifest.deck.start") }).className).toBe(lead);
    cleanup();
    deck([maya(), person("jordan", "Jordan Lee", { attention: true })], { complete: true });
    expect(screen.getByRole("button", { name: t("manifest.deck.attention") })).toBeVisible();
  });

  it("offers no report on a quiet list", () => {
    deck([maya(), jordan()]);
    expect(screen.queryByRole("button", { name: t("manifest.deck.review") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("manifest.deck.attention") })).toBeNull();
  });

  it("starts with the first person still to call", () => {
    deck([person("maya", "Maya Ruiz", { outstanding: false }), jordan()]);
    click(t("manifest.deck.start"));
    expect(shown()).toBe("Jordan Lee");
  });

  it("starts with the first person when everyone is called", () => {
    deck([
      person("maya", "Maya Ruiz", { outstanding: false }),
      person("jordan", "Jordan Lee", { outstanding: false }),
    ]);
    click(t("manifest.deck.start"));
    expect(shown()).toBe("Maya Ruiz");
  });

  it("cannot start on an empty list, and Find says nobody is on it", () => {
    deck([]);
    expect(screen.getByRole("button", { name: t("manifest.deck.start") })).toBeDisabled();
    click(t("manifest.deck.find"));
    expect(screen.getByText(t("manifest.deck.empty"))).toBeVisible();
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
    click(t("manifest.deck.start"));
    expect(shown()).toBe("Maya Ruiz");
    click(t("manifest.deck.later"));
    expect(shown()).toBe("Sam Ito");
    click(t("manifest.deck.later"));
    expect(shown()).toBe("Maya Ruiz");
  });

  it("goes on in list order when everyone is still to call", () => {
    deck([maya(), jordan(), sam(), person("ana", "Ana Cruz")]);
    click(t("manifest.deck.start"));
    expect(shown()).toBe("Maya Ruiz");
    click(t("manifest.deck.later"));
    expect(shown()).toBe("Jordan Lee");
    click(t("manifest.deck.later"));
    expect(shown()).toBe("Sam Ito");
  });

  it("opens a person with their details closed", () => {
    deck([maya(), jordan()]);
    click(t("manifest.deck.start"));
    expect(screen.queryByText("Maya Ruiz details")).toBeNull();
  });

  it("goes home when nobody else is left to call", () => {
    const { container } = deck([maya(), person("jordan", "Jordan Lee", { outstanding: false })]);
    click(t("manifest.deck.start"));
    click(t("manifest.deck.later"));
    expect(screenOf(container)).toBe("home");
    expect(shown()).toBeNull();
  });

  it("closes the last person's details when the next person opens", () => {
    deck([maya(), jordan()]);
    click(t("manifest.deck.start"));
    click(t("manifest.deck.exception"));
    expect(screen.getByText("Maya Ruiz details")).toBeVisible();
    click(t("manifest.deck.later"));
    expect(shown()).toBe("Jordan Lee");
    expect(screen.queryByText("Jordan Lee details")).toBeNull();
  });

  it("leaves the person behind when Find opens", () => {
    deck([maya(), jordan()]);
    click(t("manifest.deck.start"));
    click(t("manifest.deck.find"));
    expect(shown()).toBeNull();
  });

  it("lists people in Find without calling the list empty", () => {
    deck([maya()]);
    click(t("manifest.deck.find"));
    expect(screen.getByRole("button", { name: "Maya Ruiz" })).toBeVisible();
    expect(screen.queryByText(t("manifest.deck.empty"))).toBeNull();
  });

  it("names two people who share a name by their role too", () => {
    deck([person("sam-guest", "Sam Lee"), person("sam-crew", "Sam Lee", { role: "Crew" }), maya()]);
    click(t("manifest.deck.find"));
    expect(screen.getByRole("button", { name: "Sam Lee · Guest" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Sam Lee · Crew" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Maya Ruiz" })).toBeVisible();
  });

  it("shows a person's face when the Deck has one", () => {
    deck([person("maya", "Maya Ruiz", { photoPath: "/demo-staff/dana-reyes.webp" }), jordan()]);
    click(t("manifest.deck.start"));
    expect(document.querySelector("#deck-flow img")).not.toBeNull();
    click(t("manifest.deck.later"));
    expect(document.querySelector("#deck-flow img")).toBeNull();
    // No stand-in face either: the offline Deck carries no pictures.
    expect(screen.queryByText("JL")).toBeNull();
  });
});

describe("a needs-attention report", () => {
  it("lists the people needing attention and opens one with their details", () => {
    const { container } = deck([maya(), person("jordan", "Jordan Lee", { attention: true })]);
    click(t("manifest.deck.attention"));
    expect(screenOf(container)).toBe("attention");
    // On the report already: no second way into it.
    expect(screen.queryByRole("button", { name: t("manifest.deck.attention") })).toBeNull();
    expect(screen.queryByRole("button", { name: "Maya Ruiz" })).toBeNull();
    click("Jordan Lee");
    expect(shown()).toBe("Jordan Lee");
    expect(screen.getByText("Jordan Lee details")).toBeVisible();
  });

  it("is a report when only one of several people needs attention", () => {
    deck([maya(), jordan(), person("sam", "Sam Ito", { attention: true })]);
    expect(screen.getByRole("button", { name: t("manifest.deck.attention") })).toBeVisible();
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
    click(t("manifest.deck.review"));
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
    click(t("manifest.deck.start"));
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
    expect(screen.getByRole("status")).toHaveTextContent(t("manifest.deck.savedAboard"));
  });

  it("gives the face's room on a short phone to Next person, only once the receipt says who", () => {
    const { container } = saveFor([
      withSaving("boarded", undefined, { photoPath: "/photo/maya" }),
      jordan(),
    ]);
    const gaveWay = () => container.querySelector('[class*="max-height:640px)]:hidden"]');
    expect(gaveWay()).toBeNull();
    click("Save maya boarded");
    expect(gaveWay()).not.toBeNull();
  });

  it("says not back aboard after a dive, and staying ashore at the dock", () => {
    const { unmount } = saveFor([withSaving("not_boarded"), jordan()]);
    click("Save maya not_boarded");
    expect(screen.getByRole("status")).toHaveTextContent(t("manifest.deck.savedMissing"));
    unmount();
    saveFor([withSaving("not_boarded"), jordan()], { isDeparture: true });
    click("Save maya not_boarded");
    expect(screen.getByRole("status")).toHaveTextContent(t("manifest.deck.savedAshore"));
  });

  it("stays on the person, details closed, when a mark is taken back", () => {
    const { container } = saveFor([withSaving("cleared"), jordan()]);
    click(t("manifest.deck.exception"));
    click("Save maya cleared");
    expect(screenOf(container)).toBe("person");
    expect(shown()).toBe("Maya Ruiz");
    expect(screen.queryByText("Maya Ruiz details")).toBeNull();
  });

  it("closes the details on a receipt", () => {
    saveFor([withSaving("boarded"), jordan()]);
    click(t("manifest.deck.exception"));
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
    expect(screen.getByText(t("manifest.deck.pendingReceipt"))).toBeVisible();
    expect(screen.queryByText(t("manifest.deck.sentReceipt"))).toBeNull();
    unmount();
    saveFor([withSaving("boarded", { pending: false }), jordan()]);
    click("Save maya boarded");
    expect(screen.getByText(t("manifest.deck.sentReceipt"))).toBeVisible();
    expect(screen.queryByText(t("manifest.deck.pendingReceipt"))).toBeNull();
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
    expect(screen.queryByText(t("manifest.deck.pendingReceipt"))).toBeNull();
  });

  it("names the receipt's own observation time", () => {
    saveFor([withSaving("boarded", { observedAt: "2026-08-01T13:05:00.000Z" }), jordan()]);
    click("Save maya boarded");
    expect(document.querySelector('time[datetime="2026-08-01T13:05:00.000Z"]')).not.toBeNull();
  });

  it("hands the saved event back only while its person is open", () => {
    saveFor([withSaving("boarded", { eventId: "event-1" }), jordan()]);
    click("Save maya boarded");
    click(t("manifest.deck.next"));
    expect(shown()).toBe("Jordan Lee");
    expect(screen.getByRole("status", { name: "deck facts for jordan" })).toHaveTextContent("-|-");
    click(t("manifest.deck.find"));
    click("Maya Ruiz");
    expect(screen.getByRole("status", { name: "deck facts for maya" })).toHaveTextContent(
      "-|event-1",
    );
  });

  it("holds every control while a recorder is saving", () => {
    saveFor([maya(), jordan()]);
    click("Hold maya");
    expect(screen.getByRole("button", { name: t("manifest.deck.home") })).toBeDisabled();
    expect(screen.getByRole("button", { name: t("manifest.deck.find") })).toBeDisabled();
    expect(screen.getByRole("button", { name: t("manifest.deck.later") })).toBeDisabled();
  });

  it("shows a device warning that opens the boat's details", () => {
    saveFor([maya(), jordan()]);
    const details = screen
      .getByText(t("manifest.deck.details"), { selector: "summary" })
      .closest("details");
    expect(details?.open).toBe(false);
    click("Warn maya");
    click("This phone is almost full");
    expect(details?.open).toBe(true);
  });
});

describe("an observation time", () => {
  function setObservation(value: string) {
    fireEvent.click(screen.getByText(t("manifest.deck.details"), { selector: "summary" }));
    const field = screen.getByLabelText(`${t("manifest.deck.observe")} · America/New_York`);
    act(() => {
      fireEvent.change(field, { target: { value } });
    });
  }

  it("is handed to the recorder as the instant it names in the shop's zone", () => {
    deck([maya(), jordan()]);
    click(t("manifest.deck.start"));
    setObservation("2026-08-01T09:05");
    expect(
      screen.getByText(`${t("manifest.deck.observe")}: 2026-08-01 09:05 · America/New_York`),
    ).toBeVisible();
    expect(screen.getByRole("status", { name: "deck facts for maya" })).toHaveTextContent(
      "2026-08-01T13:05:00.000Z|-",
    );
  });

  it("says no observation time until one is set", () => {
    deck([maya(), jordan()]);
    click(t("manifest.deck.start"));
    expect(screen.queryByText(new RegExp(`^${t("manifest.deck.observe")}:`))).toBeNull();
  });

  it("goes back to now", () => {
    deck([maya(), jordan()]);
    click(t("manifest.deck.start"));
    setObservation("2026-08-01T09:05");
    click(t("manifest.deck.now"));
    expect(screen.queryByText(/2026-08-01 09:05/)).toBeNull();
    expect(screen.getByRole("status", { name: "deck facts for maya" })).toHaveTextContent("-|-");
  });
});

function HoldProbe() {
  return <output aria-label="record hold">{useDeckMutation()?.held ? "held" : "free"}</output>;
}

describe("the open person's own controls", () => {
  it("shows the standing line only for somebody who has one", () => {
    const { container } = deck([person("maya", "Maya Ruiz", { status: "Running late" }), jordan()]);
    click(t("manifest.deck.start"));
    expect(screen.getByText("Running late")).toBeVisible();
    click(t("manifest.deck.later"));
    expect(shown()).toBe("Jordan Lee");
    expect(container.querySelector("p:empty")).toBeNull();
  });

  it("opens the details from a receipt that needs review", () => {
    deck([person("maya", "Maya Ruiz", { requiresReview: true }), jordan()]);
    click(t("manifest.deck.start"));
    click("Save maya boarded");
    expect(screen.queryByText("Maya Ruiz details")).toBeNull();
    click(t("manifest.deck.review"));
    expect(screen.getByText("Maya Ruiz details")).toBeVisible();
  });

  it("holds the next record after Later, and after a receipt", () => {
    const people = [maya(), person("jordan", "Jordan Lee", { record: <HoldProbe /> })];
    deck(people);
    openPastTheHold(() => click(t("manifest.deck.start")));
    click(t("manifest.deck.later"));
    expect(screen.getByLabelText("record hold")).toHaveTextContent("held");
    cleanup();
    deck(people);
    openPastTheHold(() => click(t("manifest.deck.start")));
    click("Save maya boarded");
    click(t("manifest.deck.next"));
    expect(screen.getByLabelText("record hold")).toHaveTextContent("held");
  });
});

it("offers nothing on the server's Deck until the page is live, then opens a person ready to record", async () => {
  const ui = (
    <DeckFlow
      people={[maya(), person("jordan", "Jordan Lee", { attention: true })]}
      t={t}
      checkpoint="After dive 1"
      progress="0 of 2"
      complete={false}
      timeZone="America/New_York"
      locale="en-US"
      homeNotice={<DeckPersonChip id="maya" label="Maya missing" className="chip" />}
    />
  );
  const page = serverMarkup(ui);
  const drawn = within(page).getAllByRole("button");
  expect(drawn.length).toBeGreaterThanOrEqual(5);
  for (const button of drawn) {
    expect(button).toBeDisabled();
    expect(button.className).toMatch(/disabled:opacity-70/);
  }
  await wake(page, ui);
  for (const button of drawn) expect(button).toBeEnabled();
  fireEvent.click(within(page).getByRole("button", { name: t("manifest.deck.start") }));
  for (const button of within(page).getAllByRole("button")) expect(button).toBeEnabled();
});
