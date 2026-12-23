// @vitest-environment jsdom
import { waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

async function loadExtensionScript(file: string): Promise<void> {
  await import(/* @vite-ignore */ new URL(`../../../extension/${file}`, import.meta.url).href);
}
await loadExtensionScript("fill-padi.js");
await loadExtensionScript("protocol.js");
const { fillPadiStudentForm, SIGN_IN_PATH } = (
  globalThis as unknown as {
    DiveDayCertCheck: {
      fillPadiStudentForm: (query: unknown, origins: string[], signInPath: string) => boolean;
      SIGN_IN_PATH: string;
    };
  }
).DiveDayCertCheck;

const lena = {
  agency: "padi",
  firstName: "Lena",
  lastName: "Ortiz Vega",
  birthDate: "1990-04-12",
  email: "lena@example.test",
  certifiedOn: "2026-07-20",
};
const start = (query: unknown = lena, origins = [window.location.origin]) =>
  fillPadiStudentForm({ ...(query as object) }, origins, SIGN_IN_PATH);
const value = (selector: string) => (document.querySelector(selector) as HTMLInputElement).value;
const values = () => Array.from(document.querySelectorAll("input"), (box) => box.value);

const STUDENT_FORM = `<label>First Name<input id="first"></label>
  <label>Last Name<input id="last"></label>
  <label>Date of Birth<input id="dob" placeholder="DD/MM/YYYY"></label>
  <label>Email<input id="mail" type="email"></label>
  <label>Certification Date<input id="cert" type="date"></label>
  <button id="save">Save</button>`;

beforeEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/smp");
});

describe("fillPadiStudentForm", () => {
  it("fills the student form once the staffer opens it, and presses nothing", async () => {
    document.body.innerHTML = `<label>Search by name<input id="search"></label><button>Add Student</button>`;
    expect(start()).toBe(true);
    const search = document.querySelector("#search") as HTMLInputElement;
    search.value = "Ortiz";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.innerHTML = STUDENT_FORM;
    const pressed = vi.fn();
    dialog.addEventListener("click", pressed);
    dialog.addEventListener("submit", pressed);
    document.body.append(dialog);
    await waitFor(() => expect(value("#first")).toBe("Lena"));
    expect(value("#last")).toBe("Ortiz Vega");
    expect(value("#dob")).toBe("12/04/1990");
    expect(value("#mail")).toBe("lena@example.test");
    expect(value("#cert")).toBe("2026-07-20");
    expect(value("#search")).toBe("Ortiz");
    expect(pressed).not.toHaveBeenCalled();
  });

  it("fills one form only: the next student's stays empty", async () => {
    document.body.innerHTML = `<form>${STUDENT_FORM}</form>`;
    start();
    document.body.innerHTML = `<form>${STUDENT_FORM}</form>`;
    await Promise.resolve();
    expect(values().every((text) => text === "")).toBe(true);
  });

  it("never mixes two people: any box already holding something else stops it", () => {
    document.body.innerHTML = `<form>${STUDENT_FORM}</form>`;
    (document.querySelector("#mail") as HTMLInputElement).value = "someone.else@example.test";
    start();
    expect(value("#first")).toBe("");
    expect(value("#dob")).toBe("");
  });

  it("leaves a date empty when the box does not say which way round it goes", () => {
    document.body.innerHTML = `<form>${STUDENT_FORM.replace("DD/MM/YYYY", "Select date")}</form>`;
    start();
    expect(value("#first")).toBe("Lena");
    expect(value("#dob")).toBe("");
  });

  it("leaves out what DiveDay does not know", () => {
    document.body.innerHTML = `<form>${STUDENT_FORM}</form>`;
    start({ ...lena, birthDate: null, email: null });
    expect(value("#last")).toBe("Ortiz Vega");
    expect(value("#dob")).toBe("");
    expect(value("#mail")).toBe("");
  });

  it("types nothing into a parent's, an emergency contact's or a doubled name", () => {
    for (const boxes of [
      `<label>Parent First Name<input></label><label>Parent Last Name<input></label>`,
      `<label>Emergency contact first name<input></label><label>Emergency contact last name<input></label>`,
      `<label>First Name<input></label><label>First Name<input></label><label>Last Name<input></label>`,
    ]) {
      document.body.innerHTML = `<form>${boxes}</form>`;
      start();
      expect(values().every((text) => text === "")).toBe(true);
      window.dispatchEvent(new Event("pagehide"));
    }
  });

  it("says so and fills nothing on a sign-in, an account page or another site", () => {
    document.body.innerHTML = `<form>${STUDENT_FORM}<input type="password"></form>`;
    expect(start()).toBe(false);
    document.body.innerHTML = `<form>${STUDENT_FORM}</form>`;
    expect(start(lena, ["https://pro.padi.com"])).toBe(false);
    window.history.replaceState(null, "", "/account/profile");
    expect(start()).toBe(false);
    expect(values().every((text) => text === "")).toBe(true);
  });

  it("stops when the staffer starts typing the student in, and after ten minutes", async () => {
    document.body.innerHTML = `<label>First Name<input id="first"></label>`;
    start();
    const first = document.querySelector("#first") as HTMLInputElement;
    first.value = "E";
    first.dispatchEvent(new Event("input", { bubbles: true }));
    document.body.innerHTML = `<form>${STUDENT_FORM}</form>`;
    await Promise.resolve();
    expect(value("#first")).toBe("");

    vi.useFakeTimers();
    try {
      document.body.innerHTML = "";
      start();
      vi.advanceTimersByTime(600_000);
      document.body.innerHTML = `<form>${STUDENT_FORM}</form>`;
      await Promise.resolve();
      expect(value("#first")).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
