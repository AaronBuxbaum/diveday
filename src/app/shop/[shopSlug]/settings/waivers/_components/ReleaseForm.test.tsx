// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { ShopQuestion } from "@/lib/waivers/waiver-questions";
import { navigateTo } from "@/test/client-navigation";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import type { ReleaseFormState } from "../release-form-state";
import { ReleaseForm } from "./ReleaseForm";

beforeEach(() => navigateTo("/shop/blue-mantis/waivers"));

afterEach(cleanup);

const t = staffTranslator("en-US");
const BODY = "The release divers sign today, long enough to count as one release.";
const PUBLISHED: ShopQuestion[] = [
  { id: "insurance01", kind: "yes_no", prompt: "Do you carry dive insurance?", required: false },
];
const PUBLISH = {
  correction: t("waiversStaff.publish.correction"),
  correctionQuestions: t("waiversStaff.publish.correctionQuestions"),
};

function renderForm(
  action: (state: ReleaseFormState, data: FormData) => Promise<ReleaseFormState>,
) {
  return renderStaff(
    <ReleaseForm
      action={action}
      initialBody={BODY}
      published={{ body: BODY, questions: PUBLISHED }}
      pdfDraft={null}
      standardQuestionnaire={null}
      healthWords={[]}
      atRisk={{ divers: 27, boardingSoon: 0 }}
      status={null}
    />,
  );
}

describe("ReleaseForm", () => {
  // Dive-domain review 2, S1: the choice's words follow what changed.
  it("words the choice for a questions-only edit, and for a text edit", () => {
    renderForm(vi.fn());
    expect(screen.getByText(PUBLISH.correction)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("waiversStaff.questions.add") }));
    fireEvent.change(
      instance(screen.getAllByLabelText(t("waiversStaff.questions.promptLabel"))[1], Element),
      {
        target: { value: "How did you hear about us?" },
      },
    );
    expect(screen.getByText(PUBLISH.correctionQuestions)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(t("waiversStaff.fieldLabel")), {
      target: { value: `${BODY} And one more sentence.` },
    });
    expect(screen.getByText(PUBLISH.correction)).toBeTruthy();
  });

  // Review 2, S2: what the server refuses comes back as it was typed.
  it("stands the typed text, questions and choice back up after a refusal", async () => {
    const typed: ShopQuestion[] = [
      ...PUBLISHED,
      {
        id: "heardabout1",
        kind: "choice",
        prompt: "Heard of us?",
        required: false,
        options: ["One"],
      },
    ];
    const action = vi.fn(
      async (): Promise<ReleaseFormState> => ({
        status: "refused",
        refusal: "questions",
        questionNumber: 2,
        typed: { body: `${BODY} Edited.`, questions: typed, material: "non-material" },
      }),
    );
    const { container } = renderForm(action);
    const form = container.querySelector("form");
    if (!form) throw new Error("no form");
    fireEvent.submit(form);
    await waitFor(() =>
      expect(screen.getByText("That didn’t publish. Question 2 needs a fix.")).toBeTruthy(),
    );
    expect(
      instance(screen.getByLabelText(t("waiversStaff.fieldLabel")), HTMLTextAreaElement).value,
    ).toBe(`${BODY} Edited.`);
    const prompts = screen.getAllByLabelText(t("waiversStaff.questions.promptLabel"));
    expect(instance(prompts[1], HTMLInputElement).value).toBe("Heard of us?");
    expect(screen.getByRole("listitem", { name: "Question 2" }).textContent).toContain(
      t("waiversStaff.questions.problem.optionsCount"),
    );
    // The text changed too, so the wording pair, with the choice made.
    expect(
      instance(screen.getByRole("radio", { name: /A correction: wording only/ }), HTMLInputElement)
        .checked,
    ).toBe(true);
  });
});
