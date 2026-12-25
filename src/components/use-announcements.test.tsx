// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAnnouncements } from "./use-announcements";

afterEach(cleanup);

it("hands each notice to the newest listener without subscribing again, and stops on leaving", () => {
  let tell: (id: string) => void = () => {};
  const stop = vi.fn();
  const subscribe = vi.fn((listener: (id: string) => void) => {
    tell = listener;
    return stop;
  });
  const [older, newer] = [vi.fn(), vi.fn()];
  const { rerender, unmount } = renderHook(
    ({ onChange }) => useAnnouncements(subscribe, onChange),
    {
      initialProps: { onChange: older },
    },
  );
  rerender({ onChange: newer });
  tell("trip-1");
  expect(older).not.toHaveBeenCalled();
  expect(newer).toHaveBeenCalledExactlyOnceWith("trip-1");
  expect(subscribe).toHaveBeenCalledOnce();
  unmount();
  expect(stop).toHaveBeenCalledOnce();
});

it("listens to nothing without a store", () => {
  const onChange = vi.fn();
  renderHook(() => useAnnouncements(null, onChange));
  expect(onChange).not.toHaveBeenCalled();
});
