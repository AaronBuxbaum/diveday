// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { startTransition, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { router } from "@/test/client-navigation";
import { RowActionForm } from "./RowActionForm";

afterEach(cleanup);

/**
 * Ana is checked in, and the server's answer files her row under "Checked in": her old row, and the
 * form in it, is gone. The staffer has already scrolled down to Ben by the time the answer lands.
 */
it("leaves the desk where it scrolled to once the answered row has moved group", async () => {
  let answer = () => {};
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
    run(0);
    return 0;
  });
  function Roster() {
    const [arrived, setArrived] = useState(false);
    const checkIn = async () => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      // What the action's own revalidated response does to the page.
      startTransition(() => setArrived(true));
    };
    return arrived ? (
      <p>Checked in: Ana</p>
    ) : (
      <RowActionForm action={checkIn} sendFailedLabel="failed">
        <button type="submit">Check in Ana</button>
      </RowActionForm>
    );
  }
  render(<Roster />);
  window.scrollY = 100;
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check in Ana" })));
  window.scrollY = 900;
  await act(async () => answer());
  expect(await screen.findByText("Checked in: Ana")).toBeInTheDocument();
  expect(scrollTo).not.toHaveBeenCalled();
  expect(router.refresh.mock.calls.length).toBeLessThanOrEqual(1);
});
