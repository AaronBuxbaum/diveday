// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { PAPER_WAIVER_IDLE, type PaperWaiverFormState } from "@/lib/waivers/paper-waiver-form";
import { renderStaff } from "@/test/staff-intl";
import { PaperWaiverControl } from "./PaperWaiverControl";

afterEach(cleanup);

const t = staffTranslator("en-US");
const OPEN = t("shared.paperWaiver.markSignedOnPaper");
const RECORD = t("shared.paperWaiver.recordPaperSignature");

const idle = async (): Promise<PaperWaiverFormState> => PAPER_WAIVER_IDLE;

it("opens on the very render a page notice lands, never one render late", () => {
  const formInEachCommit: boolean[] = [];
  const recordCommit = () =>
    formInEachCommit.push(screen.queryByRole("button", { name: RECORD }) !== null);
  const control = (noticed: boolean) => (
    <Profiler id="waiver" onRender={recordCommit}>
      <PaperWaiverControl action={idle} surface="roster" offersNamesake defaultOpen={noticed} />
    </Profiler>
  );
  const { rerender } = renderStaff(control(false));
  expect(screen.getByRole("button", { name: OPEN })).toBeInTheDocument();

  formInEachCommit.length = 0;
  rerender(control(true));

  expect(formInEachCommit.length).toBeGreaterThan(0);
  expect(formInEachCommit).not.toContain(false);
});
