// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { controls, view } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import { DOUBLE_TAP_GUARD_MS } from "./DeckFlow";
import { DeckRollCall } from "./DeckRollCall";

const staff = staffTranslator("en-US");
const inAct = (on: boolean) => Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", on);
const button = (name: string) => screen.getByRole("button", { name });
const rendered = () => new Promise((done) => setImmediate(() => setImmediate(done)));

afterEach(() => {
  inAct(true);
  cleanup();
  vi.useRealTimers();
});

/** `act` would render between the timer and the tap; a phone need not, so React's own scheduler runs here. */
it("a person opened just as the last hold runs out can still be recorded", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  render(<DeckRollCall view={view()} controls={controls()} details={null} />);
  inAct(false);
  button(staff("manifest.deck.start")).click();
  await rendered();
  button(staff("manifest.deck.find")).click();
  await rendered();
  vi.advanceTimersByTime(DOUBLE_TAP_GUARD_MS);
  button("Marcus Reed").click();
  await rendered();
  vi.advanceTimersByTime(60_000);
  await rendered();
  expect(button("Record Marcus Reed aboard")).toBeEnabled();
});

it("one tap on the first screen, as the last person's hold runs out, still leaves the record live", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const current = view();
  current.manifest.divers.splice(1);
  current.crewWithKeys = [];
  const record = async () => ({ ok: true as const, observedAt: "", eventId: "e1", pending: true });
  render(<DeckRollCall view={current} controls={{ ...controls(), record }} details={null} />);
  inAct(false);
  button(staff("manifest.deck.start")).click();
  await rendered();
  vi.advanceTimersByTime(DOUBLE_TAP_GUARD_MS);
  await rendered();
  button("Record Priya Shah aboard").click();
  await rendered();
  button(staff("manifest.deck.next")).click();
  await rendered();
  vi.advanceTimersByTime(DOUBLE_TAP_GUARD_MS);
  button(staff("manifest.deck.start")).click();
  await rendered();
  vi.advanceTimersByTime(60_000);
  await rendered();
  expect(button("Record Priya Shah aboard")).toBeEnabled();
});
