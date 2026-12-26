// @vitest-environment jsdom

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { forgetAllKeptTyped } from "@/components/KeepTypedOnRefusal";
import { resolveDiverNotice } from "@/i18n/diver-notice-text";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { AddCertificationForm } from "./AddCertificationForm";

vi.mock("../card-actions", () => ({ addCardAction: vi.fn() }));
vi.mock("../card-assist-actions", () => ({ readCardPhotoAction: vi.fn() }));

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

function addForm(code?: string, keptScope = "blue-mantis.desk.person-1") {
  const notice = code
    ? resolveDiverNotice({ notice: code, form: "cards", personId: "person-1", locale: "en-US" })
    : undefined;
  return (
    <AddCertificationForm
      t={t}
      personId="person-1"
      groupStatus={notice}
      canAssist={false}
      keptScope={keptScope}
    />
  );
}

it("keeps the agency, card and number after a refusal, and opens the form to fix them", async () => {
  const { container, rerender } = render(addForm());
  const blank = picked(container);
  pickAndSend(container);
  expect(picked(container)).toEqual(blank);
  rerender(addForm("card-not-added"));
  await waitFor(() => expect(picked(container)).toEqual(["ssi", "level:rescue", "x"]));
  const form = instance(control(container, "agency").form, HTMLFormElement);
  expect(new FormData(form).get("certification")).toBe("level:rescue");
  expect(form.closest("details")?.open).toBe(true);
});

it("starts blank after a card is added, and after another form on the page is refused", () => {
  const { container, rerender } = render(addForm());
  const blank = picked(container);
  pickAndSend(container);
  rerender(addForm("captured"));
  expect(picked(container)).toEqual(blank);
  rerender(addForm("invalid"));
  expect(picked(container)).toEqual(blank);
});

it("shows none of it to the next staffer, on another diver, or after signing out", () => {
  const { container } = render(addForm());
  const blank = picked(container);
  pickAndSend(container);
  cleanup();
  for (const scope of ["blue-mantis.other.person-1", "blue-mantis.desk.person-2"]) {
    const next = render(addForm("card-not-added", scope));
    expect(picked(next.container)).toEqual(blank);
    cleanup();
  }
  forgetAllKeptTyped();
  const back = render(addForm("card-not-added"));
  expect(picked(back.container)).toEqual(blank);
});
