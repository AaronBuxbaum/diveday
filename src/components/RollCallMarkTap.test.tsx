// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serverMarkup, wake } from "@/test/server-markup";
import { RollCallMarkTap } from "./RollCallMarkTap";

afterEach(cleanup);

const mark = (onTap: () => void, busy = false) => (
  <RollCallMarkTap state="toCall" label="Mark boarded" busy={busy} onTap={onTap} />
);

describe("RollCallMarkTap", () => {
  it("offers no mark the page cannot record, then records the first tap it offers", async () => {
    const onTap = vi.fn();
    const page = serverMarkup(mark(onTap));
    const button = within(page).getByRole("button", { name: "Mark boarded" });
    expect(button).toBeDisabled();
    await wake(page, mark(onTap));
    await userEvent.click(button);
    expect(onTap).toHaveBeenCalledOnce();
  });

  it("is ready at once when it is drawn after the page is live, and rests while a tap saves", () => {
    const view = render(mark(() => {}));
    expect(screen.getByRole("button", { name: "Mark boarded" })).toBeEnabled();
    view.rerender(mark(() => {}, true));
    expect(screen.getByRole("button", { name: "Mark boarded" })).toBeDisabled();
  });
});
