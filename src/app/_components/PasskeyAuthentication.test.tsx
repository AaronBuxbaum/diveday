// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PasskeyAuthentication } from "./PasskeyAuthentication";

vi.mock("@/app/actions/passkeys", () => ({
  beginPasskeySignInAction: vi.fn(),
  beginPasskeyStepUpAction: vi.fn(),
  completePasskeySignInAction: vi.fn(),
  completePasskeyStepUpAction: vi.fn(),
}));
const { supportsPasskeys } = vi.hoisted(() => ({ supportsPasskeys: vi.fn(() => true) }));
vi.mock("@/features/accounts/passkeys", () => ({ browserSupportsPasskeys: supportsPasskeys }));

beforeEach(() => supportsPasskeys.mockReturnValue(true));
afterEach(cleanup);

const props = { label: "Use a passkey", pendingLabel: "Waiting", errorLabel: "Failed" };

it("offers the button where the browser supports passkeys", () => {
  render(<PasskeyAuthentication {...props} />);
  expect(screen.getByRole("button", { name: "Use a passkey" })).toBeTruthy();
});

it("draws nothing where it does not", () => {
  supportsPasskeys.mockReturnValue(false);
  const { container } = render(<PasskeyAuthentication {...props} />);
  expect(container.innerHTML).toBe("");
});
