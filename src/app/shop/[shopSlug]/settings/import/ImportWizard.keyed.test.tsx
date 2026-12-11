// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { ImportWizard } from "./ImportWizard";
import { importWizardCopy } from "./import-wizard-copy";

const navigation = vi.hoisted(() => ({ bfcacheId: "_b_0_" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ bfcacheId: navigation.bfcacheId }) }));
vi.mock("./actions", () => ({
  importContactsAction: vi.fn(),
  previewContactImportAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  navigation.bfcacheId = "_b_0_";
});

const t = staffTranslator("en-US");
const copy = importWizardCopy(t, "FareHarbor");

function wizard() {
  return (
    <ImportWizard
      diversHref="/shop/blue-mantis/divers"
      intro="Upload contacts.csv"
      copy={copy}
      locale="en-US"
      timeZone="America/New_York"
    />
  );
}

it("opens a fresh visit to Import with no file from the visit before", async () => {
  const { rerender } = render(wizard());
  await userEvent.upload(
    screen.getByLabelText(copy.chooseFile, { selector: "input" }),
    new File(["full_name,email\nJane Diver,jane@example.com\n"], "contacts.csv", {
      type: "text/csv",
    }),
  );
  await waitFor(() => expect(screen.getByText(copy.stats.diversInFile)).toBeInTheDocument());

  navigation.bfcacheId = "_b_7_";
  rerender(wizard());

  expect(screen.queryByText(copy.stats.diversInFile)).not.toBeInTheDocument();
  expect(screen.queryByText("contacts.csv")).not.toBeInTheDocument();
});

it("keeps the file across a re-render of the same visit", async () => {
  const { rerender } = render(wizard());
  await userEvent.upload(
    screen.getByLabelText(copy.chooseFile, { selector: "input" }),
    new File(["full_name,email\nJane Diver,jane@example.com\n"], "contacts.csv", {
      type: "text/csv",
    }),
  );
  await waitFor(() => expect(screen.getByText(copy.stats.diversInFile)).toBeInTheDocument());

  rerender(wizard());

  expect(screen.getByText(copy.stats.diversInFile)).toBeInTheDocument();
});
