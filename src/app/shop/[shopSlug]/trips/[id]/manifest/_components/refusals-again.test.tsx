// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SAFETY_TOAST_MS } from "@/components/Toast";
import "@/test/client-navigation";
import { SnagAnswer, type SnagCopy, SnagNoteForm } from "./BoatSnagControls";
import { DeckCountForm } from "./DeckCountForm";
import { PreDepartureCheckList } from "./PreDepartureCheckList";
import { SeenGroup } from "./SeenGroup";

const REFUSED = "That didn’t save. Tap again.";
const snagCopy: SnagCopy = {
  snagsHeading: "Problems",
  snagFixed: "Fixed",
  snagStillThere: "Still there",
  snagSaving: "Saving…",
  noteProblem: "Note a problem",
  noteItemLabel: "Which item?",
  noteItemPlaceholder: "Pick an item",
  noteLabel: "What’s wrong?",
  noteSave: "Save note",
  noteRefused: REFUSED,
  errorRefusal: REFUSED,
};
const radio = { id: "radio", label: "Radio check" };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function twoRefusals(
  control: ReactElement,
  buttonName: string | RegExp,
  fill: () => void = () => {},
) {
  vi.useFakeTimers();
  render(control);
  const tap = async () => {
    fill();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: buttonName, hidden: true }));
    });
  };
  await tap();
  expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent(REFUSED);
  await act(async () => {
    vi.advanceTimersByTime(SAFETY_TOAST_MS + 1000);
  });
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull();
  await tap();
  expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent(REFUSED);
}

describe("a manifest save refused twice says so twice", () => {
  const error = async () => ({ ok: false, reason: "error" }) as const;

  it("on a problem marked fixed", async () => {
    await twoRefusals(
      <SnagAnswer snagId="s1" action={error} copy={snagCopy} offerStillThere />,
      "Fixed",
    );
  });

  it.each(["error", "note_invalid"] as const)("on a problem noted (%s)", async (reason) => {
    await twoRefusals(
      <SnagNoteForm items={[radio]} action={async () => ({ ok: false, reason })} copy={snagCopy} />,
      "Save note",
      () => {
        fireEvent.change(screen.getByLabelText("Which item?"), { target: { value: "radio" } });
        fireEvent.change(screen.getByLabelText("What’s wrong?"), { target: { value: "Crackles" } });
      },
    );
  });

  it("on a boat check", async () => {
    await twoRefusals(
      <PreDepartureCheckList
        action={error}
        items={[{ ...radio, printLine: "Radio check: not checked" }]}
        copy={{
          ...snagCopy,
          heading: "Before you leave",
          summary: "0 of 1 checked",
          checkedLabel: "Checked",
          uncheckedLabel: "Not checked",
          confirmClear: "Tap again to clear",
        }}
        atDeparture
      />,
      /Radio check/,
    );
  });

  it("on the count on deck", async () => {
    await twoRefusals(
      <DeckCountForm
        action={error}
        counted={8}
        max={99}
        copy={{
          label: "Counted",
          save: "Save",
          saving: "Saving…",
          invalid: "Use a number",
          error: REFUSED,
        }}
      />,
      "Save",
      () => fireEvent.change(screen.getByLabelText("Counted"), { target: { value: "8" } }),
    );
  });

  it("on a sighting", async () => {
    const refuse = async () => ({ status: "error" }) as const;
    await twoRefusals(
      <SeenGroup
        chips={[{ slug: "green-turtle", name: "Green turtle" }]}
        tallies={[]}
        copy={{
          heading: "Seen",
          consequence: "Divers read this.",
          delete: "Delete",
          refusal: REFUSED,
          offlineLabel: "Offline",
          connectivity: {
            online: "Online",
            onlineTitle: "Connected",
            offlineTitle: "No connection",
          },
        }}
        recordAction={refuse}
        deleteAction={refuse}
      />,
      "Green turtle",
    );
  });
});
