// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderStaff } from "@/test/staff-intl";
import { tripCreditAction } from "../trip-credit-actions";
import { TripCreditForms } from "./TripCreditForms";

vi.mock("../trip-credit-actions", () => ({ tripCreditAction: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const words = {
  grant: "Grant promotional credit",
  more: "Grant more credit",
};
const props = {
  personId: "person",
  currency: "usd",
  locale: "en-US",
  balanceCents: 20_000,
  canGrant: true,
  grantAttemptId: "grant-1",
  options: [
    {
      bookingId: "booking-1",
      attemptId: "redeem-1",
      title: "Two-tank reef",
      date: "July 25, 2026, 8:00 AM EDT",
      fareCents: 10_000,
    },
  ],
};

describe("trip credit intent controls", () => {
  it("keeps the same grant intent until success and requires an explicit new grant", async () => {
    vi.mocked(tripCreditAction).mockResolvedValue({
      ok: true,
      kind: "grant",
      amountCents: 5_000,
      balanceCents: 25_000,
      currency: "usd",
    });
    renderStaff(<TripCreditForms {...props} />);
    await userEvent.type(screen.getByLabelText("Amount (USD)"), "50");
    await userEvent.click(screen.getByRole("button", { name: words.grant }));
    await waitFor(() => expect(tripCreditAction).toHaveBeenCalledTimes(1));
    const posted = vi.mocked(tripCreditAction).mock.calls[0][1];
    expect(posted.get("attemptId")).toBe("grant-1");
    expect(posted.get("amount")).toBe("50");
    expect(await screen.findByRole("button", { name: words.more })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: words.grant })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: words.more }));
    expect(screen.getByRole("button", { name: words.grant })).toBeInTheDocument();
    expect(document.querySelector<HTMLInputElement>('input[name="attemptId"]')?.value).not.toBe(
      "grant-1",
    );
  });
  it("posts the quoted full fare and shows promotional value with the remaining balance", async () => {
    vi.mocked(tripCreditAction).mockResolvedValue({
      ok: true,
      kind: "redeem",
      amountCents: 10_000,
      balanceCents: 10_000,
      currency: "usd",
    });
    renderStaff(<TripCreditForms {...props} canGrant={false} />);
    expect(screen.queryByRole("button", { name: words.grant })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Apply $100.00 credit" }));
    expect(
      await screen.findByText("Applied $100.00 trip credit to the fare. Balance: $100.00."),
    ).toBeInTheDocument();
    const posted = vi.mocked(tripCreditAction).mock.calls[0][1];
    expect(posted.get("kind")).toBe("redeem");
    expect(posted.get("bookingId")).toBe("booking-1");
    expect(posted.get("expectedFareCents")).toBe("10000");
  });
  it("disables an unaffordable fare and retains long translated labels as visible text", () => {
    renderStaff(<TripCreditForms {...props} canGrant={false} balanceCents={9_000} />, "es-ES");
    expect(screen.getByRole("button", { name: "Aplicar $100.00 de crédito" })).toBeDisabled();
    expect(screen.getByText("Aplicar a una reserva pendiente de pago")).toBeInTheDocument();
  });
});
