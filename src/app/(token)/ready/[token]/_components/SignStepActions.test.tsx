// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import {
  READINESS_BLOCKERS,
  type ReadinessBlockerCode,
} from "@/lib/boarding/readiness-blocker-codes";
import type { DiverChecklistItem } from "@/lib/boarding/readiness-summary";
import { SignStepActions } from "./SignStepActions";

vi.mock("../waiver-actions", () => ({ openWaiverFromReady: async () => {} }));

/**
 * The sign step's two doors (ADR 20261008-course-forms). The forms door opens
 * on what the enrollment owes, not only on the blocker readiness raises: with
 * `COURSE_FORMS_BLOCK_BOARDING` at warn-only there is no blocker, and the
 * send's direct link was the only way in.
 */
const t = diverTranslator("en-US");
const formsLabel = t("ready.signCourseForms");

afterEach(cleanup);

function owed(code: ReadinessBlockerCode): DiverChecklistItem {
  const { category, checklistState } = READINESS_BLOCKERS[code];
  return {
    category,
    state: checklistState,
    detailCode: code,
    code,
    actionable: [{ code }],
    blockers: [{ code }],
  };
}

function renderStep(courseFormsOwed: boolean, item?: DiverChecklistItem) {
  return render(
    <SignStepActions
      token="tok"
      item={item}
      courseFormsOwed={courseFormsOwed}
      actionButton="btn"
      t={t}
    />,
  );
}

describe("SignStepActions", () => {
  it("offers the forms door from owed forms alone, with no blocker raised", () => {
    renderStep(true);
    expect(screen.getByRole("link", { name: formsLabel })).toHaveAttribute(
      "href",
      "/ready/tok/forms",
    );
  });

  it.each(["en-US", "es-ES"] as const)(
    "offers owed course forms beside an unsigned waiver in %s",
    (locale) => {
      const translate = diverTranslator(locale);
      render(
        <SignStepActions
          token="tok"
          item={owed("waiver_pending")}
          courseFormsOwed={true}
          actionButton="btn"
          t={translate}
        />,
      );
      expect(
        screen.getByRole("button", { name: translate("ready.signWaiver") }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: translate("ready.signCourseForms") }),
      ).toBeInTheDocument();
    },
  );

  it("names forms owed even when readiness raises no blocking code", () => {
    renderStep(true);
    expect(screen.getByRole("link", { name: t("ready.signCourseForms") })).toBeInTheDocument();
  });

  it("does not invent a course-form obligation for a waiver alone", () => {
    renderStep(false, owed("waiver_pending"));
    expect(
      screen.queryByRole("link", { name: t("ready.signCourseForms") }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("ready.signWaiver") })).toBeInTheDocument();
  });

  it("renders nothing when no form is owed and nothing blocks", () => {
    const { container } = renderStep(false);
    expect(container).toBeEmptyDOMElement();
  });

  it("still opens the door from the blocker when the owed list says nothing", () => {
    renderStep(false, owed("course_form_unsigned"));
    expect(screen.getByRole("link", { name: formsLabel })).toBeInTheDocument();
  });
});
