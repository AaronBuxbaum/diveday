// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLandedFragment, usePressedFragmentLink } from "./use-landed-fragment";

beforeEach(() => window.history.replaceState(null, "", "/trip"));
afterEach(cleanup);

const changeTo = (hash: string) =>
  act(() => {
    window.history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

it("hands over the fragment on arrival, on each change, and again when asked to revisit", () => {
  window.history.replaceState(null, "", "/trip#jard%C3%ADn");
  const onLand = vi.fn();
  const { rerender, unmount } = renderHook(({ revisit }) => useLandedFragment(onLand, revisit), {
    initialProps: { revisit: "a" },
  });
  expect(onLand.mock.calls).toEqual([["jardín", "arrival"]]);
  rerender({ revisit: "a" });
  expect(onLand).toHaveBeenCalledTimes(1);
  changeTo("#crew");
  expect(onLand).toHaveBeenLastCalledWith("crew", "change");
  rerender({ revisit: "b" });
  expect(onLand).toHaveBeenLastCalledWith("crew", "arrival");
  unmount();
  changeTo("#gone");
  expect(onLand).toHaveBeenCalledTimes(3);
});

it("says nothing without a fragment, and passes a malformed one through", () => {
  const onLand = vi.fn();
  renderHook(() => useLandedFragment(onLand));
  expect(onLand).not.toHaveBeenCalled();
  changeTo("#50%");
  expect(onLand).toHaveBeenCalledWith("50%", "change");
});

it("hears a pressed link to this page even when its fragment is already current", () => {
  window.history.replaceState(null, "", "/trip#offers");
  const onPress = vi.fn();
  function Page() {
    usePressedFragmentLink(onPress);
    return (
      <>
        <a href="/trip#offers">Offers</a>
        <a href="/elsewhere#offers">Elsewhere</a>
      </>
    );
  }
  render(<Page />);
  fireEvent.click(screen.getByText("Offers"));
  expect(onPress.mock.calls).toEqual([["offers"]]);
  screen.getByText("Elsewhere").addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(screen.getByText("Elsewhere"));
  expect(onPress).toHaveBeenCalledTimes(1);
});
