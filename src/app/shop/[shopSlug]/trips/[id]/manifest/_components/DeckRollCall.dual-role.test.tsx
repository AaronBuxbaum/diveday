// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";
import { openPastTheHold } from "@/test/deck-hold";
import { aDeckPayload, aDeckView, type DeckRollCallAction } from "@/test/deck-view";
import "@/test/client-navigation";
import { staffTranslator } from "@/i18n/staff-messages";
import { loadLiveDeckWords } from "@/test/live-deck-words";
import { callArgs } from "@/test/mock-calls";
import { DeckRollCall } from "./DeckRollCall";
import { boardedAt, diver, notBackAt } from "./diver-roll-call.test-support";
import type { DiverRollCallContext } from "./diver-roll-call-context";

const staff = staffTranslator("en-US");

beforeAll(loadLiveDeckWords);
afterEach(cleanup);

const CONFLICTING_DOCK_REPORTS: RollCallCausalContext = {
  meetingDay: 0,
  observedEvidenceIds: ["server:dock-boarded", "server:dock-not_boarded"],
  conflict: true,
  orderingUnknown: true,
  unknownMeetingDay: false,
  evidence: (["boarded", "not_boarded"] as const).map((status) => ({
    id: `server:dock-${status}`,
    status,
    recordedByName: "Keiko Tanaka",
    occurredAt: "2026-09-11T12:22:00.000Z",
    note: null,
    meetingDay: 0,
  })),
};

function dualRole(state: "boarded" | "missing" | "awaiting" | "conflict" = "boarded") {
  const guestAction = vi.fn<DeckRollCallAction>(
    async () => ({ ok: true, eventId: "guest-new", status: "boarded" }) as const,
  );
  const crewAction = vi.fn<DeckRollCallAction>(
    async () => ({ ok: true, eventId: "crew-new", status: "boarded" }) as const,
  );
  const divers = ["Shared Person", "Guest Two", "Guest Three", "Guest Four"].map(
    (fullName, index) =>
      diver({
        bookingId: `seat-${index}`,
        personId: `person-${index}`,
        fullName,
        rollCall: boardedAt(),
      }),
  );
  const crew: DiverRollCallContext["crew"] = ["Shared Person", "Crew Two", "Crew Three"].map(
    (fullName, index) => ({
      id: index === 0 ? "person-0" : `crew-${index}`,
      fullName,
      roles: ["divemaster"],
      standingRatings: [],
      emergencyContactName: null,
      emergencyContactPhone: null,
      buddyAlert: null,
      rollCall: boardedAt(),
    }),
  );
  if (state === "missing") divers[0].rollCall = notBackAt();
  if (state === "awaiting") {
    divers[0].rollCall = undefined;
    crew[0].rollCall = undefined;
  }
  if (state === "conflict") {
    divers[0].rollCall = { ...boardedAt(), evidenceConflict: true };
    divers[0].rollCallContext = CONFLICTING_DOCK_REPORTS;
  }
  const checkpoint = state === "conflict" ? "departure" : "after_dive_1";
  const view = aDeckView({
    divers,
    crew,
    checkpoint,
    rollCall: guestAction,
    crewRollCall: crewAction,
  });
  render(
    DeckRollCall({
      view,
      payload: aDeckPayload(view),
      checkpoint: checkpoint === "departure" ? "Before departure" : "After dive 1",
      details: null,
      buddiesEnabled: true,
    }),
  );
  return { guestAction, crewAction };
}

it("counts six physical people while retaining seven independently selectable role records", () => {
  const { guestAction, crewAction } = dualRole();
  expect(screen.getByText("6 of 6 people accounted for")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
  expect(screen.getByRole("button", { name: "Shared Person · Guest" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Shared Person · Crew" })).toBeVisible();
  expect(guestAction).not.toHaveBeenCalled();
  expect(crewAction).not.toHaveBeenCalled();
});

it.each(["missing", "awaiting", "conflict"] as const)(
  "keeps the shared person unresolved for a %s guest role despite independent crew evidence",
  (state) => {
    dualRole(state);
    expect(screen.getByText("5 of 6 people accounted for")).toBeVisible();
    expect(screen.queryByText("Everyone is accounted for")).toBeNull();
  },
);

it("records guest and crew roles in separate scalar submissions with separate receipts", async () => {
  const { guestAction, crewAction } = dualRole("awaiting");
  fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name: "Shared Person · Guest" }));
  });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Record Shared Person aboard" })),
  );
  await waitFor(() => expect(guestAction).toHaveBeenCalledTimes(1));
  expect(crewAction).not.toHaveBeenCalled();
  const [, guest] = callArgs(guestAction);
  expect(guest.get("bookingId")).toBe("seat-0");
  expect(guest.get("status")).toBe("boarded");
  expect(guest.has("personId")).toBe(false);
  expect(await screen.findByText(staff("manifest.deck.savedAboard"))).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name: "Shared Person · Crew" }));
  });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Record Shared Person aboard" })),
  );
  await waitFor(() => expect(crewAction).toHaveBeenCalledTimes(1));
  expect(guestAction).toHaveBeenCalledTimes(1);
  const [, member] = callArgs(crewAction);
  expect(member.get("personId")).toBe("person-0");
  expect(member.get("status")).toBe("boarded");
  expect(member.has("bookingId")).toBe(false);
  expect(await screen.findByText(staff("manifest.deck.savedAboard"))).toBeVisible();
});

it.each(["Guest", "Crew"] as const)(
  "posts the named %s role's scalar ordinary status",
  async (role) => {
    const { guestAction, crewAction } = dualRole("awaiting");
    const action = role === "Guest" ? guestAction : crewAction;
    const other = role === "Guest" ? crewAction : guestAction;
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: `Shared Person · ${role}` }));
    });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Record Shared Person aboard" })),
    );
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(other).not.toHaveBeenCalled();
    const posted = action.mock.calls[0]?.[1];
    expect(posted?.get("status")).toBe("boarded");
    expect(posted?.get(role === "Guest" ? "bookingId" : "personId")).toBe(
      role === "Guest" ? "seat-0" : "person-0",
    );
    expect(posted?.has(role === "Guest" ? "personId" : "bookingId")).toBe(false);
  },
);
