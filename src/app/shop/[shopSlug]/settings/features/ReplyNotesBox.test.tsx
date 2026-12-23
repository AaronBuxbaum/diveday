// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { instance } from "@/test/narrow";
import { ReplyNotesBox } from "./ReplyNotesBox";

afterEach(cleanup);

it("publishes the hydrated flag once mounted and passes its props through", () => {
  render(<ReplyNotesBox name="notes" defaultValue="hello" />);
  const box = screen.getByRole("textbox");
  expect(box.getAttribute("data-hydrated")).toBe("true");
  expect(instance(box, HTMLTextAreaElement).name).toBe("notes");
  expect(instance(box, HTMLTextAreaElement).value).toBe("hello");
});
