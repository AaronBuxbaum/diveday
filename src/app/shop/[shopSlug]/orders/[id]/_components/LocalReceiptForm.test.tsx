// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { type LocalReceiptState, recordLocalReceiptAction } from "../../local-order-actions";
import { LocalReceiptForm } from "./LocalReceiptForm";

vi.mock("../../local-order-actions", () => ({ recordLocalReceiptAction: vi.fn() }));

const staff = staffTranslator("en-US");

afterEach(cleanup);

describe("LocalReceiptForm", () => {
  it("still says how the money came in after a refused receipt", async () => {
    const sent: (FormDataEntryValue | null)[] = [];
    vi.mocked(recordLocalReceiptAction).mockImplementation(
      async (_previous: unknown, form: FormData): Promise<LocalReceiptState> => {
        sent.push(form.get("collection"));
        return { error: "invalid" };
      },
    );
    renderStaff(
      <LocalReceiptForm
        orderId="order-1"
        attemptId="attempt-1"
        totalCents={12_000}
        currency="usd"
        step="0.01"
      />,
    );
    const method = screen.getByLabelText(staff("orders.localDue.method"));
    const record = screen.getByRole("button", { name: staff("orders.localDue.record") });
    fireEvent.change(method, { target: { value: "card_machine" } });
    await act(async () => fireEvent.click(record));
    expect(screen.getByText(staff("orders.localDue.invalid"))).toBeInTheDocument();
    expect(method).toHaveValue("card_machine");
    await act(async () => fireEvent.click(record));
    expect(sent).toEqual(["card_machine", "card_machine"]);
  });
});
