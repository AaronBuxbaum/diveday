// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/actions/held-sends", () => ({
  releaseHeldSendAction: vi.fn(),
  undoHeldSendAction: vi.fn(),
}));
vi.mock("../counter-actions", () => ({ settledCounterPaymentHrefAction: vi.fn() }));
vi.mock("@/components/SendHold", () => ({
  SendHold: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
}));

const { CounterPaymentHold } = await import("./CounterPaymentHold");

const COPY = {
  label: "Record payment",
  cash: "Cash",
  cardMachine: "Card machine",
  heldCash: "Recording cash",
  heldCardMachine: "Recording card",
  undo: "Undo",
};

function holdOnReload() {
  return (
    <StrictMode>
      <CounterPaymentHold
        orderId="order-1"
        hold={vi.fn()}
        copy={COPY}
        initialHold={{
          ticket: { id: "held-1", runAt: 0, holdMs: 8_000 },
          collection: "cash",
        }}
        leaveUrl="/shop/reef/orders/order-1/leave"
        tooLateHref="/shop/reef/orders/order-1?notice=payment-undo-too-late"
      />
    </StrictMode>
  );
}

const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CounterPaymentHold leaving", () => {
  it("records nothing when React mounts the draining hold twice", async () => {
    render(holdOnReload());
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("records the held payment once the row really leaves", async () => {
    const view = render(holdOnReload());
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    view.unmount();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/shop/reef/orders/order-1/leave",
      expect.objectContaining({ body: JSON.stringify({ heldId: "held-1" }) }),
    );
  });
});
