// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { type PdfDraftAnswer, PdfDraftButton } from "./PdfDraftButton";

afterEach(cleanup);

const t = staffTranslator("en-US");

async function draftWith(answer: PdfDraftAnswer) {
  renderStaff(
    <>
      <PdfDraftButton draft={async () => answer} fieldId="release-body" />
      <textarea id="release-body" defaultValue="" />
    </>,
  );
  const file = new File(["%PDF-1.7"], "release.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText(t("assistsFront.waiver.label")), {
    target: { files: [file] },
  });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: t("assistsFront.waiver.draft") })),
  );
  return instance(document.getElementById("release-body"), HTMLTextAreaElement);
}

describe("PdfDraftButton", () => {
  it("fills the editor, and lists each paragraph it left out for the owner to check", async () => {
    const field = await draftWith({
      status: "drafted",
      body: "Release of Liability\n\nI understand that diving carries risks.",
      leftOut: [
        { reason: "signature", excerpt: "Signature: ________" },
        { reason: "medical", excerpt: "Do you have asthma?" },
      ],
    });
    expect(field.value).toBe("Release of Liability\n\nI understand that diving carries risks.");
    expect(screen.getByText(t("assistsFront.waiver.leftOutHeading"))).toBeInTheDocument();
    expect(
      screen.getByText(
        `${t("assistsFront.waiver.leftOutReason.signature")}: “Signature: ________”`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${t("assistsFront.waiver.leftOutReason.medical")}: “Do you have asthma?”`),
    ).toBeInTheDocument();
  });

  it("says a release was too long rather than filling the editor with part of it", async () => {
    const field = await draftWith({ status: "too_long" });
    expect(field.value).toBe("");
    expect(screen.getByText(t("assistsFront.waiver.tooLong"))).toBeInTheDocument();
  });

  it("says a file could not be read, and fills nothing", async () => {
    const field = await draftWith({ status: "failed" });
    expect(field.value).toBe("");
    expect(screen.getByText(/^That file could not be read as a waiver/)).toBeInTheDocument();
  });
});
