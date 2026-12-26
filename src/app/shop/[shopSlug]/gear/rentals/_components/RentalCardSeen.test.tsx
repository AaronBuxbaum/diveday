// @vitest-environment jsdom

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { RentalCardSeen } from "./RentalCardSeen";

vi.mock("../actions", () => ({ recordCounterRentalCardAction: vi.fn() }));

const t = staffTranslator("en-US");

function control(container: HTMLElement, name: string) {
  const found = container.querySelector(`form [name="${name}"]`);
  if (found instanceof HTMLSelectElement) return found;
  return instance(found, HTMLInputElement);
}

const picked = (container: HTMLElement) =>
  ["agency", "certification", "identifier"].map((name) => control(container, name).value);

function pickAndSend(container: HTMLElement) {
  fireEvent.change(control(container, "agency"), { target: { value: "ssi" } });
  fireEvent.change(control(container, "certification"), { target: { value: "level:rescue" } });
  fireEvent.change(control(container, "identifier"), { target: { value: "x" } });
  const form = instance(control(container, "agency").form, HTMLFormElement);
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  form.reset();
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

function cardSeen(refused: boolean) {
  return (
    <RentalCardSeen
      t={t}
      personId="person-1"
      from="2026-12-26"
      until="2026-12-26"
      summary={{ verifiedLevel: null, drysuit: false, unverified: 0 }}
      minor={false}
      drysuitOnOffer={false}
      refused={refused}
      keptScope="blue-mantis.desk.person-1"
    />
  );
}

it("keeps the agency, card and number after a refusal, with the form open", async () => {
  const { container, rerender } = render(cardSeen(false));
  pickAndSend(container);
  rerender(cardSeen(true));
  await waitFor(() => expect(picked(container)).toEqual(["ssi", "level:rescue", "x"]));
  const form = instance(control(container, "agency").form, HTMLFormElement);
  expect(new FormData(form).get("certification")).toBe("level:rescue");
  expect(form.closest("details")?.open).toBe(true);
});

it("starts blank once the card is recorded", async () => {
  const { container, rerender } = render(cardSeen(false));
  const blank = picked(container);
  pickAndSend(container);
  rerender(cardSeen(true));
  await waitFor(() => expect(picked(container)).not.toEqual(blank));
  pickAndSend(container);
  rerender(cardSeen(false));
  await waitFor(() => expect(picked(container)).toEqual(blank));
  expect(window.sessionStorage).toHaveLength(0);
});
