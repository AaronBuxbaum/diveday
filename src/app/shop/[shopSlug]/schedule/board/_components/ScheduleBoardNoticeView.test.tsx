// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ScheduleBoardNoticeView } from "./ScheduleBoardNoticeView";

vi.mock("@/app/shop/[shopSlug]/_components/RescheduleHold", () => ({
  RescheduleHold: () => null,
}));

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

it("accumulates separate move results and consumes their query parameters once", () => {
  const first = "2 gear assignments were released.";
  const second = "1 gear assignment was released.";
  window.history.replaceState(
    {},
    "",
    "/shop/reef/schedule/board?week=2026-10-26&builder=moved&result=move-one",
  );
  const props = {
    initialNotice: null,
    notice: { tone: "warning" as const, message: first },
    gearMessage: first,
  };
  const view = render(
    <StrictMode>
      <ScheduleBoardNoticeView {...props} resultId="move-one" resultKey="move-one" />
    </StrictMode>,
  );

  expect(screen.getByText(first)).toBeVisible();
  expect(window.location.search).toBe("?week=2026-10-26");

  window.history.replaceState({}, "", "/shop/reef/schedule/board?builder=moved&result=move-two");
  view.rerender(
    <StrictMode>
      <ScheduleBoardNoticeView
        {...props}
        notice={{ tone: "warning", message: second }}
        gearMessage={second}
        resultId="move-two"
        resultKey="move-two"
      />
    </StrictMode>,
  );

  expect(screen.getByText(first)).toBeVisible();
  expect(screen.getByText(second)).toBeVisible();
  expect(window.location.search).toBe("");
});

it("consumes a move result with no gear warning and keeps its undo hold in the URL", () => {
  const view = render(
    <ScheduleBoardNoticeView
      initialNotice={null}
      notice={undefined}
      gearMessage={undefined}
      resultId={undefined}
    />,
  );

  window.history.replaceState(
    {},
    "",
    "/shop/reef/schedule/board?week=2026-10-26&add=full&builder=moved&on=2030-12-11&result=move-one&held=hold-one&tell=2#week",
  );
  view.rerender(
    <ScheduleBoardNoticeView
      initialNotice={null}
      notice={{ tone: "success", message: "Moved" }}
      gearMessage={undefined}
      resultId={undefined}
      resultKey="move-one"
    />,
  );

  expect(window.location.pathname + window.location.search + window.location.hash).toBe(
    "/shop/reef/schedule/board?week=2026-10-26&add=full&held=hold-one&tell=2#week",
  );
});

it("leaves the router's own history state alone, so a refresh in place keeps the result", () => {
  const routerState = { __NA: true };
  window.history.replaceState(routerState, "", "/shop/reef/schedule/board?builder=moved");
  render(
    <ScheduleBoardNoticeView
      initialNotice={null}
      notice={{ tone: "success", message: "Moved" }}
      gearMessage={undefined}
      resultId={undefined}
      resultKey="move-one"
    />,
  );
  expect(window.location.search).toBe("");
  expect(window.history.state).toEqual(routerState);
});
