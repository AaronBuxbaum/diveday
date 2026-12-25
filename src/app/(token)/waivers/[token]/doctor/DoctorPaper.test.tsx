// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { renderDiver } from "@/test/intl";
import { DoctorAnswers } from "./DoctorAnswers";
import { DoctorPaper, SheetAnswers } from "./DoctorPaper";
import type { DoctorAnswersState } from "./doctor-core";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const t = diverTranslator("en-US");

const OPEN: DoctorAnswersState = {
  status: "open",
  items: [{ label: "Question 3", prompt: "I struggle with moderate exercise." }],
  source: "From the form you answered.",
};

function Page({ answer }: { answer: (form: FormData) => DoctorAnswersState }) {
  return (
    <DoctorPaper action={async (_previous, form) => answer(form)}>
      <main>
        <DoctorAnswers />
      </main>
      <section data-testid="sheet">
        <SheetAnswers
          omitted="Not in this printout"
          whole={t("waiver.doctor.answersWhole")}
          note={t("waiver.doctor.answersNote")}
        />
      </section>
    </DoctorPaper>
  );
}

async function unlock(birthdate: string) {
  const field = screen.getByLabelText(t("waiver.doctor.birthdateLabel"));
  fireEvent.change(field, { target: { value: birthdate } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: t("waiver.doctor.unlock") }));
  });
}

/**
 * **The doctor's sheet prints what this tab unlocked, and only that** (security review of layer
 * r5-3). The answers reach the sheet from
 * the unlock's own result, never from the server's markup.
 */
describe("the doctor's paper", () => {
  it("says the answers are not included until the date of birth matches", async () => {
    renderDiver(<Page answer={() => ({ status: "mismatch" })} />);
    const sheet = screen.getByTestId("sheet");
    expect(within(sheet).getByText("Not in this printout")).toBeInTheDocument();
    await unlock("1990-01-01");
    expect(screen.getByText(t("waiver.doctor.unlockMismatch"))).toBeInTheDocument();
    expect(within(sheet).getByText("Not in this printout")).toBeInTheDocument();
    expect(within(sheet).queryByText("Question 3")).toBeNull();
  });

  it("prints the unlocked answers once the date matches, and never the date itself", async () => {
    const seen: FormData[] = [];
    renderDiver(
      <Page
        answer={(form) => {
          seen.push(form);
          return OPEN;
        }}
      />,
    );
    await unlock("1984-03-09");
    expect(seen).toHaveLength(1);
    const sheet = screen.getByTestId("sheet");
    expect(within(sheet).getByText("Question 3")).toBeInTheDocument();
    expect(within(sheet).getByText("I struggle with moderate exercise.")).toBeInTheDocument();
    expect(within(sheet).queryByText("Not in this printout")).toBeNull();
    expect(sheet.textContent).not.toContain("1984");
    expect(sheet.querySelector("form, input, button, a")).toBeNull();
  });

  it("prints the whole questionnaire once the unlock settles on it", async () => {
    renderDiver(<Page answer={() => ({ status: "whole" })} />);
    await unlock("1990-01-01");
    expect(
      within(screen.getByTestId("sheet")).getByText(t("waiver.doctor.answersWhole")),
    ).toBeInTheDocument();
  });

  it("forgets the answers with the render: a fresh page prints none", async () => {
    const { unmount } = renderDiver(<Page answer={() => OPEN} />);
    await unlock("1984-03-09");
    unmount();
    renderDiver(<Page answer={() => OPEN} />);
    const sheet = screen.getByTestId("sheet");
    expect(within(sheet).getByText("Not in this printout")).toBeInTheDocument();
    expect(within(sheet).queryByText("Question 3")).toBeNull();
  });

  it("prints nothing unlocked outside the page's own paper", () => {
    renderDiver(
      <SheetAnswers
        omitted="Not in this printout"
        whole={t("waiver.doctor.answersWhole")}
        note={t("waiver.doctor.answersNote")}
      />,
    );
    expect(screen.getByText("Not in this printout")).toBeInTheDocument();
  });
});
