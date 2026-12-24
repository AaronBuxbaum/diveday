// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ShoreAlertTickReset } from "./ShoreAlertTickReset";

afterEach(cleanup);

function draw(drawnFor: string) {
  const { container } = render(
    <form>
      <input name="shoreAlertEmail" defaultValue={drawnFor} />
      <input type="checkbox" name="shoreAlertConsent" defaultChecked={drawnFor !== ""} />
      <input type="hidden" name="shoreAlertConsentFor" defaultValue={drawnFor} />
      <ShoreAlertTickReset />
    </form>,
  );
  const field = (name: string) => {
    const found = container.querySelector<HTMLInputElement>(`[name="${name}"]`);
    if (!found) throw new Error(`Missing ${name}`);
    return found;
  };
  return {
    email: field("shoreAlertEmail"),
    consent: field("shoreAlertConsent"),
    consentFor: field("shoreAlertConsentFor"),
  };
}

it("unticks the consent once the address differs, however often it is edited", () => {
  const { email, consent, consentFor } = draw("dock@example.com");
  fireEvent.input(email, { target: { value: "DOCK@example.com " } });
  expect(consent.checked).toBe(true);
  fireEvent.input(email, { target: { value: "boat@example.com" } });
  expect(consent.checked).toBe(false);
  expect(consentFor.value).toBe("");
  fireEvent.click(consent);
  fireEvent.input(email, { target: { value: "boats@example.com" } });
  expect(consent.checked).toBe(false);
});

it("leaves a new tick alone when no address was on file", () => {
  const { email, consent } = draw("");
  fireEvent.click(consent);
  fireEvent.input(email, { target: { value: "boat@example.com" } });
  expect(consent.checked).toBe(true);
});
