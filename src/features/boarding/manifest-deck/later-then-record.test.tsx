// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { controls, view } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import { openPastTheHold } from "@/test/deck-hold";
import type { OfflineTripControls } from "./controls";
import { DeckRollCall } from "./DeckRollCall";

const staff = staffTranslator("en-US");
afterEach(cleanup);

it("a second quick tap on Check later records nobody", async () => {
  const record = vi.fn<OfflineTripControls["record"]>(async () => ({
    ok: true,
    observedAt: "2026-08-01T12:05:00.000Z",
    eventId: "e1",
    pending: true,
  }));
  render(<DeckRollCall view={view()} controls={{ ...controls(), record }} details={null} />);
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.start") }));
  });
  fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.later") }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Record Marcus Reed aboard" }));
  });
  expect(record).not.toHaveBeenCalled();
});
