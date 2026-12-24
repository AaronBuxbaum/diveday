// @vitest-environment jsdom

import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { CourseTeachingNoteForm } from "./CourseTeachingNoteForm";

const staff = staffTranslator("en-US");

const undo = vi.hoisted(() => vi.fn());
vi.mock("@/app/actions/undo", () => ({ undoAction: undo }));
afterEach(cleanup);

it("offers an id-based Undo for a deleted note without sending its words back", async () => {
  const action = vi.fn().mockResolvedValue({ ok: true, note: null, deletedRevision: 3 });
  renderStaff(
    <CourseTeachingNoteForm tripId="departure" note="Private teaching plan" action={action} />,
  );
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: staff("trips.coursePulse.delete") }));
  expect(await screen.findByRole("button", { name: "Undo" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(""));
  await userEvent.setup().click(screen.getByRole("button", { name: "Undo" }));
  const form = instance(undo.mock.calls.at(-1)?.[0], FormData);
  expect(Object.fromEntries(form)).toEqual({
    undo: "course-teaching-note",
    undoTrip: "departure",
    undoRevision: "3",
  });
});
