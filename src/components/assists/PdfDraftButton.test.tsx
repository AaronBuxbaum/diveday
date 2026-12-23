// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { instance } from "@/test/narrow";
import { type PdfDraftAnswer, PdfDraftButton } from "./PdfDraftButton";

afterEach(cleanup);

const words = {
  label: "Start from your current waiver",
  hint: "Choose its PDF.",
  draft: "Draft from PDF",
  drafting: "Reading the PDF…",
  failed: "That file could not be read as a waiver.",
  tooLong: "This release is longer than one draft can hold.",
  leftOutHeading: "Left out of the draft:",
  leftOutReason: { signature: "Signature lines", medical: "Medical questions" },
};

async function draftWith(answer: PdfDraftAnswer) {
  render(
    <>
      <PdfDraftButton draft={async () => answer} fieldId="release-body" words={words} />
      <textarea id="release-body" defaultValue="" />
    </>,
  );
  const file = new File(["%PDF-1.7"], "release.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText(words.label), { target: { files: [file] } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: words.draft })));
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
    expect(screen.getByText(words.leftOutHeading)).toBeInTheDocument();
    expect(screen.getByText("Signature lines: “Signature: ________”")).toBeInTheDocument();
    expect(screen.getByText("Medical questions: “Do you have asthma?”")).toBeInTheDocument();
  });

  it("says a release was too long rather than filling the editor with part of it", async () => {
    const field = await draftWith({ status: "too_long" });
    expect(field.value).toBe("");
    expect(screen.getByText(words.tooLong)).toBeInTheDocument();
  });

  it("says a file could not be read, and fills nothing", async () => {
    const field = await draftWith({ status: "failed" });
    expect(field.value).toBe("");
    expect(screen.getByText(words.failed)).toBeInTheDocument();
  });
});
