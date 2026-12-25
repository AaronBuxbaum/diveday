// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SAFETY_TOAST_MS } from "@/components/Toast";
import "@/test/client-navigation";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { SnagAnswer, SnagNoteForm } from "./BoatSnagControls";
import { DeckCountForm } from "./DeckCountForm";
import { PreDepartureCheckList } from "./PreDepartureCheckList";
import { SeenGroup } from "./SeenGroup";

const staff = staffTranslator("en-US");

const REFUSED = "That didn’t save. Try it again.";
const radio = { id: "radio", label: "Radio check" };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function twoRefusals(
  control: ReactElement,
  buttonName: string | RegExp,
  fill: () => void = () => {},
  refused = REFUSED,
) {
  vi.useFakeTimers();
  renderStaff(control);
  const tap = async () => {
    fill();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: buttonName, hidden: true }));
    });
  };
  await tap();
  expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent(refused);
  await act(async () => {
    vi.advanceTimersByTime(SAFETY_TOAST_MS + 1000);
  });
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull();
  await tap();
  expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent(refused);
}

describe("a manifest save refused twice says so twice", () => {
  const error = async () => ({ ok: false, reason: "error" }) as const;

  it("on a problem marked fixed", async () => {
    await twoRefusals(<SnagAnswer snagId="s1" action={error} offerStillThere />, "Fixed");
  });

  it.each(["error", "note_invalid"] as const)("on a problem noted (%s)", async (reason) => {
    await twoRefusals(
      <SnagNoteForm items={[radio]} action={async () => ({ ok: false, reason })} />,
      "Save note",
      () => {
        fireEvent.change(screen.getByLabelText(staff("trips.preDepartureCheck.noteItemLabel")), {
          target: { value: "radio" },
        });
        fireEvent.change(screen.getByLabelText(staff("trips.preDepartureCheck.noteLabel")), {
          target: { value: "Crackles" },
        });
      },
      reason === "note_invalid" ? "Write what’s wrong, up to 280 characters." : REFUSED,
    );
  });

  it("on a boat check", async () => {
    await twoRefusals(
      <PreDepartureCheckList
        action={error}
        items={[{ ...radio, printLine: "Radio check: not checked" }]}
        summary="Before you leave the dock: 0 of 1 checked"
        atDeparture
      />,
      /Radio check/,
    );
  });

  it("on the count on deck", async () => {
    await twoRefusals(
      <DeckCountForm action={error} counted={8} max={99} />,
      "Save count",
      () =>
        fireEvent.change(screen.getByLabelText(staff("manifest.deckCount.label")), {
          target: { value: "8" },
        }),
      "That didn’t save. Check your connection and tap again.",
    );
  });

  it("on a sighting", async () => {
    const refuse = async () => ({ status: "error" }) as const;
    await twoRefusals(
      <SeenGroup
        chips={[{ slug: "green-turtle", name: "Green turtle" }]}
        tallies={[]}
        siteName="Molasses Reef"
        recordAction={refuse}
        deleteAction={refuse}
      />,
      "Green turtle",
      () => {},
      "No signal. Tap it again when the boat has bars.",
    );
  });
});
