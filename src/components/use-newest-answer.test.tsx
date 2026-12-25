// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useNewestAnswer } from "./use-newest-answer";

function setUp(first: string | null) {
  const asked: PromiseWithResolvers<string>[] = [];
  const ask = vi.fn(() => {
    const next = Promise.withResolvers<string>();
    asked.push(next);
    return next.promise;
  });
  const onAnswer = vi.fn();
  const onFailure = vi.fn();
  const hook = renderHook(
    ({ question }: { question: string | null }) =>
      useNewestAnswer({ question, ask: () => ask(), onAnswer, onFailure }),
    { initialProps: { question: first } },
  );
  return { ...hook, asked, ask, onAnswer, onFailure };
}

it("asks nothing for a null question, and once per question however often it renders", () => {
  const { rerender, ask } = setUp(null);
  expect(ask).not.toHaveBeenCalled();
  rerender({ question: "a" });
  rerender({ question: "a" });
  expect(ask).toHaveBeenCalledTimes(1);
});

it("drops an answer whose question was replaced, whichever lands last", async () => {
  const { rerender, asked, onAnswer } = setUp("a");
  rerender({ question: "b" });
  await act(async () => asked[1]?.resolve("for b"));
  await act(async () => asked[0]?.resolve("for a"));
  expect(onAnswer.mock.calls).toEqual([["for b"]]);
});

it("reports the newest question's failure and not a replaced one's", async () => {
  const { rerender, asked, onAnswer, onFailure } = setUp("a");
  rerender({ question: "b" });
  await act(async () => asked[0]?.reject(new Error("offline")));
  expect(onFailure).not.toHaveBeenCalled();
  await act(async () => asked[1]?.reject(new Error("offline")));
  expect(onFailure).toHaveBeenCalledTimes(1);
  expect(onAnswer).not.toHaveBeenCalled();
});

it("drops the answer once the asker is gone", async () => {
  const { unmount, asked, onAnswer } = setUp("a");
  unmount();
  await act(async () => asked[0]?.resolve("late"));
  expect(onAnswer).not.toHaveBeenCalled();
});
