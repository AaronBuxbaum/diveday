// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { MedicalStanding } from "./MedicalStanding";

afterEach(cleanup);

const t = staffTranslator("en-US");
const EVALUATION = { name: t("divers.waiver.openClearanceDocument") };

function standing(overrides: Partial<ComponentProps<typeof MedicalStanding>> = {}) {
  return render(
    <MedicalStanding
      line={{ text: "Cleared on Jul 1", tone: "text-success" }}
      waiver={{
        id: "record-1",
        medicalClearancePhysicianName: "Dr. Imani Reyes",
        medicalClearanceDocumentOnFile: true,
        medicalClearanceDocumentFromDiver: true,
      }}
      canOpenEvaluation
      t={t}
      {...overrides}
    />,
  );
}

describe("MedicalStanding", () => {
  it("names the physician and opens the evaluation, saying the diver sent it", () => {
    standing();
    expect(screen.getByText("Cleared on Jul 1")).toBeVisible();
    expect(screen.getByText(/Dr\. Imani Reyes/)).toBeVisible();
    expect(screen.getByRole("link", EVALUATION)).toHaveAttribute(
      "href",
      "/api/medical-clearances/record-1",
    );
    expect(screen.getByRole("link", EVALUATION)).not.toHaveClass("bg-primary");
    expect(screen.getByText(t("divers.waiver.evaluationFromDiver"))).toBeVisible();
  });

  it("offers no evaluation to a reader who may not open it", () => {
    standing({ canOpenEvaluation: false });
    expect(screen.queryByRole("link", EVALUATION)).toBeNull();
  });

  it("offers no evaluation when none is on file", () => {
    standing({
      waiver: {
        id: "record-1",
        medicalClearancePhysicianName: null,
        medicalClearanceDocumentOnFile: false,
        medicalClearanceDocumentFromDiver: false,
      },
    });
    expect(screen.queryByRole("link", EVALUATION)).toBeNull();
    expect(screen.queryByText(t("divers.waiver.evaluationFromDiver"))).toBeNull();
  });

  it("draws nothing for a release with no medical answer to tell", () => {
    expect(standing({ line: null }).container).toBeEmptyDOMElement();
  });
});
