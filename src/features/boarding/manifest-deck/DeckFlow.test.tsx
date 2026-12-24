// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { staffTranslator } from "@/i18n/staff-messages";
import { DeckFlow, type DeckPerson, useDeckMutation } from "./DeckFlow";

const staff = staffTranslator("en-US");

afterEach(cleanup);
const t = offlineManifestTranslator("en-US");

function RecordButton({ id, name, onRecord }: { id: string; name: string; onRecord: () => void }) {
  const deck = useDeckMutation();
  return (
    <button
      type="button"
      onClick={() => {
        onRecord();
        deck?.saved(id, "boarded", { eventId: "fresh-event" });
      }}
    >
      Record {name} aboard
    </button>
  );
}

function setup({ attention = false, withHomeNotice = false } = {}) {
  const record = vi.fn();
  const people: DeckPerson[] = ["Maya Ruiz", "Jordan Lee"].map((name, index) => ({
    id: `person-${index}`,
    name,
    role: "Guest",
    outstanding: true,
    eventId: `older-event-${index}`,
    record: <RecordButton id={`person-${index}`} name={name} onRecord={record} />,
    details: <p>{name} details</p>,
  }));
  render(
    <DeckFlow
      people={people}
      t={t}
      checkpoint="After dive 1"
      progress="0 of 2"
      complete={false}
      timeZone="America/New_York"
      locale="en-US"
      attention={attention ? <p>Missing-person report</p> : undefined}
      homeNotice={withHomeNotice ? <p role="status">Pending roll-call warning</p> : undefined}
    />,
  );
  return { record };
}

describe("Deck individual recording", () => {
  it("shows the pending warning on home without crowding the recording receipt", () => {
    setup({ withHomeNotice: true });
    expect(screen.getByText("Pending roll-call warning")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.start") }));
    fireEvent.click(screen.getByRole("button", { name: "Record Maya Ruiz aboard" }));
    expect(screen.queryByText("Pending roll-call warning")).toBeNull();
    expect(screen.getByRole("button", { name: staff("manifest.deck.next") })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.home") }));
    expect(screen.getByText("Pending roll-call warning")).toBeVisible();
  });
  it("Start, skip, Find and selecting a person never submit evidence", () => {
    const { record } = setup();
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.start") }));
    expect(screen.getByRole("heading", { name: "Maya Ruiz" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.later") }));
    expect(screen.getByRole("heading", { name: "Jordan Lee" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Maya" } });
    fireEvent.click(screen.getByRole("button", { name: "Maya Ruiz" }));
    expect(record).not.toHaveBeenCalled();
  });

  it("keeps unresolved reports visible and gives review the primary home action", () => {
    const { record } = setup({ attention: true });
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.review") }));
    expect(screen.getByText("Missing-person report")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.start") }));
    expect(screen.getByRole("button", { name: "Needs attention" })).toBeVisible();
    expect(record).not.toHaveBeenCalled();
  });
});
