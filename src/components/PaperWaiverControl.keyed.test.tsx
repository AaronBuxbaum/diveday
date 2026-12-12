// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, expect, it } from "vitest";
import { PaperWaiverControl } from "@/components/PaperWaiverControl";
import type { PaperWaiverCopy } from "@/components/paper-waiver-copy";
import { PAPER_WAIVER_IDLE, type PaperWaiverFormState } from "@/lib/waivers/paper-waiver-form";

afterEach(cleanup);

const COPY: PaperWaiverCopy = {
  markSignedOnPaper: "Signed on paper",
  medicalAttestationLabel: "I reviewed the medical questionnaire",
  medicalAttestationMinorLabel: "I reviewed it and the parent answered the health questions",
  recording: "Recording",
  recordPaperSignature: "Record paper signature",
  neverMind: "Never mind",
  guardian: {
    nameLabel: "Co-signer",
    relationshipLabel: "Relationship",
    relationshipChoose: "Choose one",
    relationshipOptions: [{ value: "parent", label: "Parent" }],
    namesakeLabel: "I watched both of them sign",
  },
  refusals: {
    medical_attestation: { text: "Confirm you reviewed the questionnaire.", tone: "warning" },
    guardian_name: { text: "The co-signer’s name is the diver’s own.", tone: "danger" },
    identity_unconfirmed: { text: "This seat is held.", tone: "danger" },
    refusal_stands: { text: "A physician did not clear this diver.", tone: "danger" },
    error: { text: "That paper waiver couldn’t be recorded.", tone: "danger" },
  },
};

const idle = async (): Promise<PaperWaiverFormState> => PAPER_WAIVER_IDLE;

it("opens on the very render a page notice lands, never one render late", () => {
  const formInEachCommit: boolean[] = [];
  const recordCommit = () =>
    formInEachCommit.push(
      screen.queryByRole("button", { name: COPY.recordPaperSignature }) !== null,
    );
  const control = (noticed: boolean) => (
    <Profiler id="waiver" onRender={recordCommit}>
      <PaperWaiverControl action={idle} copy={COPY} offersNamesake defaultOpen={noticed} />
    </Profiler>
  );
  const { rerender } = render(control(false));
  expect(screen.getByRole("button", { name: COPY.markSignedOnPaper })).toBeInTheDocument();

  formInEachCommit.length = 0;
  rerender(control(true));

  expect(formInEachCommit.length).toBeGreaterThan(0);
  expect(formInEachCommit).not.toContain(false);
});
