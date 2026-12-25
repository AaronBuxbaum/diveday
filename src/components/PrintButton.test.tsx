// @vitest-environment jsdom
import { within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { serverMarkup, wake } from "@/test/server-markup";
import { PrintButton } from "./PrintButton";

it("waits for the page's code before it offers to print", async () => {
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  const page = serverMarkup(<PrintButton label="Print" />);
  const button = within(page).getByRole("button", { name: "Print" });
  expect(button).toBeDisabled();
  await wake(page, <PrintButton label="Print" />);
  await userEvent.click(button);
  expect(print).toHaveBeenCalledOnce();
});
