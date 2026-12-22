// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { GEAR_IMPORT_ALIASES, GEAR_IMPORT_COLUMNS } from "@/features/gear/gear-import";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { router } from "@/test/client-navigation";
import { ExistingImportReview } from "./ExistingImportReview";

vi.mock("./review-actions", () => ({ reviewExistingImportAction: vi.fn() }));

afterEach(() => {
  cleanup();
});

const gearHistory = "Tag,serviced_on\nTANK-1,2026-01-01\n";

function review() {
  return (
    <StaffIntlProvider
      locale="en-US"
      timeZone="America/New_York"
      namespaces={["gear.import.existing", "words.busy.importing"]}
    >
      <ExistingImportReview
        kind="gear"
        columns={{ gear: GEAR_IMPORT_COLUMNS }}
        aliases={GEAR_IMPORT_ALIASES}
      />
    </StaffIntlProvider>
  );
}

function serviceCsv() {
  const csv = new File([gearHistory], "service.csv", { type: "text/csv" });
  Object.defineProperty(csv, "text", { value: async () => gearHistory });
  return csv;
}

const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]');

it("reads a file chosen before the page hydrated", async () => {
  const container = document.createElement("div");
  container.innerHTML = renderToString(review());
  document.body.appendChild(container);
  const input = fileInput();
  if (!input) throw new Error("no file input in the server HTML");
  Object.defineProperty(input, "files", { configurable: true, value: [serviceCsv()] });

  render(review(), { container, hydrate: true });

  expect(await screen.findByLabelText("1. Tag", { exact: true })).toBeInTheDocument();
});

it("opens a fresh visit with no file from the visit before", async () => {
  const { rerender } = render(review());
  const input = fileInput();
  if (!input) throw new Error("no file input");
  await userEvent.upload(input, serviceCsv());
  expect(await screen.findByLabelText("1. Tag", { exact: true })).toBeInTheDocument();

  router.bfcacheId = "_b_3_";
  rerender(review());

  expect(screen.queryByLabelText("1. Tag", { exact: true })).not.toBeInTheDocument();
});
