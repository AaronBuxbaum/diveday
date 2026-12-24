// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { MedicalAnswers } from "./MedicalAnswers";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const flagged = [{ id: "Chest pain", prompt: "Chest pain", yes: true }];

/** Issue #2157: the full questionnaire is read on purpose, never at rest. */
describe("MedicalAnswers", () => {
  it("shows only the flagged prompts until the tap, then every answer", async () => {
    const show = vi.fn(async () => ({
      ok: true as const,
      answers: [
        { id: "q1", prompt: "Chest pain", yes: true },
        { id: "q2", prompt: "Asthma", yes: false },
      ],
    }));
    renderStaff(<MedicalAnswers flagged={flagged} show={show} emptyText={null} />);
    expect(screen.queryByText("Asthma")).toBeNull();
    expect(show).not.toHaveBeenCalled();

    const showAnswers = screen.getByRole("button", {
      name: staff("waiversStaff.record.showAnswers"),
    });
    expect(showAnswers).not.toHaveClass("bg-primary");
    fireEvent.click(showAnswers);

    await waitFor(() => expect(screen.getByText("Asthma")).toBeInTheDocument());
    expect(
      screen.queryByRole("button", { name: staff("waiversStaff.record.showAnswers") }),
    ).toBeNull();
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("says so when the answers could not be shown", async () => {
    const show = vi.fn(async () => ({ ok: false as const }));
    renderStaff(<MedicalAnswers flagged={[]} show={show} emptyText={null} />);

    fireEvent.click(screen.getByRole("button", { name: staff("waiversStaff.record.showAnswers") }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        staff("waiversStaff.record.showAnswersFailed"),
      ),
    );
  });

  it("offers no tap to a reader who may not read every answer", () => {
    renderStaff(
      <MedicalAnswers
        flagged={[]}
        emptyText="Only an owner or manager can read the full questionnaire."
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Only an owner or manager/)).toBeInTheDocument();
  });
});
