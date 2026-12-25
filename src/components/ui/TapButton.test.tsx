// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { focusOnMount } from "@/components/focus-on-mount";
import { serverMarkup, wake } from "@/test/server-markup";
import { TapButton } from "./TapButton";

afterEach(cleanup);

describe("TapButton", () => {
  it("takes no tap in the server's markup, and takes one once the page is live", async () => {
    const onClick = vi.fn();
    const ui = <TapButton onClick={onClick}>Go</TapButton>;
    const page = serverMarkup(ui);
    const button = within(page).getByRole("button", { name: "Go" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("data-tap-waiting");
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();

    await wake(page, ui);
    expect(within(page).getByRole("button", { name: "Go" })).toBe(button);
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("data-tap-waiting");
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("dims only while it waits, whatever its own class says", async () => {
    const ui = <TapButton className="px-2">Go</TapButton>;
    const page = serverMarkup(ui);
    const button = within(page).getByRole("button");
    expect(button).toHaveClass("px-2", "opacity-70");
    await wake(page, ui);
    expect(button).toHaveAttribute("class", "px-2");
  });

  it("leaves a submit button live, because its form posts without the page's code", async () => {
    function Asks({ asks }: { asks: boolean }) {
      return <TapButton type={asks ? "button" : "submit"}>Go</TapButton>;
    }
    expect(within(serverMarkup(<Asks asks={false} />)).getByRole("button")).toBeEnabled();
    expect(within(serverMarkup(<Asks asks />)).getByRole("button")).toBeDisabled();
  });

  it("keeps the caller's disabled after the page is live", async () => {
    const ui = <TapButton disabled>Go</TapButton>;
    const page = serverMarkup(ui);
    await wake(page, ui);
    expect(within(page).getByRole("button")).toBeDisabled();
  });

  it("is live, and takes focus, in the first commit of a button mounted later", async () => {
    const committed: boolean[] = [];
    function Opens() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <TapButton onClick={() => setOpen(true)}>Open</TapButton>
          {open ? (
            <TapButton
              ref={(button) => {
                if (button) committed.push(button.disabled);
                focusOnMount(button);
              }}
            >
              Confirm
            </TapButton>
          ) : null}
        </>
      );
    }
    const page = serverMarkup(<Opens />);
    await wake(page, <Opens />);
    await userEvent.click(within(page).getByRole("button", { name: "Open" }));
    expect(within(page).getByRole("button", { name: "Confirm" })).toHaveFocus();
    expect(new Set(committed)).toEqual(new Set([false]));
  });

  it("wakes under the finger when its code is here but React has not reached it, and takes that tap", async () => {
    const onClick = vi.fn();
    const shell = Promise.withResolvers<void>();
    const ui = (
      <main ref={() => shell.resolve()}>
        <Suspense>
          <TapButton onClick={onClick}>Go</TapButton>
        </Suspense>
      </main>
    );
    const page = serverMarkup(ui);
    const button = within(page).getByRole("button", { name: "Go" });
    const root = hydrateRoot(page, ui);
    onTestFinished(() => act(() => root.unmount()));
    await shell.promise;
    expect(button).toBeDisabled();
    button.dispatchEvent(new Event("touchstart", { bubbles: true, cancelable: true }));
    expect(button).toBeEnabled();
    button.click();
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("never submits its form unless it is told to", () => {
    render(
      <>
        <TapButton>Arm</TapButton>
        <TapButton type="submit">Send</TapButton>
      </>,
    );
    expect(screen.getByRole("button", { name: "Arm" })).toHaveAttribute("type", "button");
    expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute("type", "submit");
  });
});
