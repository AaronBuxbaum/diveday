// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { router } from "@/test/client-navigation";
import { renderStaff } from "@/test/staff-intl";
import { ImportWizard } from "./ImportWizard";

vi.mock("./actions", () => ({
  importContactsAction: vi.fn(),
  previewContactImportAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
});

const t = staffTranslator("en-US");
const chooseFile = t("settings.import.wizard.chooseFile");
const diversInFile = t("settings.import.wizard.stats.diversInFile");

function wizard() {
  return (
    <ImportWizard
      diversHref="/shop/blue-mantis/divers"
      intro="Upload contacts.csv"
      locale="en-US"
      timeZone="America/New_York"
    />
  );
}

it("opens a fresh visit to Import with no file from the visit before", async () => {
  const { rerender } = renderStaff(wizard());
  await userEvent.upload(
    screen.getByLabelText(chooseFile, { selector: "input" }),
    new File(["full_name,email\nJane Diver,jane@example.com\n"], "contacts.csv", {
      type: "text/csv",
    }),
  );
  await waitFor(() => expect(screen.getByText(diversInFile)).toBeInTheDocument());

  router.bfcacheId = "_b_7_";
  rerender(wizard());

  expect(screen.queryByText(diversInFile)).not.toBeInTheDocument();
  expect(screen.queryByText("contacts.csv")).not.toBeInTheDocument();
});

it("keeps the file across a re-render of the same visit", async () => {
  const { rerender } = renderStaff(wizard());
  await userEvent.upload(
    screen.getByLabelText(chooseFile, { selector: "input" }),
    new File(["full_name,email\nJane Diver,jane@example.com\n"], "contacts.csv", {
      type: "text/csv",
    }),
  );
  await waitFor(() => expect(screen.getByText(diversInFile)).toBeInTheDocument());

  rerender(wizard());

  expect(screen.getByText(diversInFile)).toBeInTheDocument();
});
