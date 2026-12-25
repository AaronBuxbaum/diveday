// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TapButton } from "@/components/ui/TapButton";
import { instance } from "@/test/narrow";
import { serverMarkup, wake } from "@/test/server-markup";
import { useHashTargetReveal } from "./use-hash-target-reveal";

function Disclosure({ onReveal }: { onReveal: () => void }) {
  const details = useRef<HTMLDetailsElement>(null);
  useHashTargetReveal(details, onReveal);
  return (
    <>
      <details ref={details} data-testid="details">
        <summary>Cards</summary>
        <div id="deep card">
          <TapButton>Verify</TapButton>
        </div>
      </details>
      <p id="outside">Elsewhere</p>
    </>
  );
}

const scrollIntoView = vi.fn();

beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
    run(0);
    return 0;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  scrollIntoView.mockClear();
  window.history.replaceState(null, "", window.location.pathname);
});

const details = () => instance(screen.getByTestId("details"), HTMLDetailsElement);

describe("useHashTargetReveal", () => {
  it("focuses a first control the server's page drew, once it is live", async () => {
    window.history.replaceState(null, "", "#deep%20card");
    const page = serverMarkup(<Disclosure onReveal={() => {}} />);
    await wake(page, <Disclosure onReveal={() => {}} />);
    expect(within(page).getByText("Verify")).toHaveFocus();
  });

  it("opens for an encoded fragment inside it and focuses the target's first control", () => {
    window.location.hash = "#deep%20card";
    const onReveal = vi.fn();
    render(<Disclosure onReveal={onReveal} />);
    expect(details().open).toBe(true);
    expect(onReveal).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "start" });
    expect(screen.getByRole("button", { name: "Verify" })).toHaveFocus();
  });

  it("stays shut for a fragment outside it, and opens on a later hash change", () => {
    window.location.hash = "#outside";
    const onReveal = vi.fn();
    render(<Disclosure onReveal={onReveal} />);
    expect(details().open).toBe(false);
    window.location.hash = "#deep%20card";
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(details().open).toBe(true);
  });

  it("listens no longer once it is gone", () => {
    const onReveal = vi.fn();
    const { unmount } = render(<Disclosure onReveal={onReveal} />);
    unmount();
    window.location.hash = "#deep%20card";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(onReveal).not.toHaveBeenCalled();
  });
});
