// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { GEAR_IMPORT_ALIASES, GEAR_IMPORT_COLUMNS } from "@/features/gear/gear-import";
import { staffTranslator } from "@/i18n/staff-messages";
import { ExistingImportReview } from "./ExistingImportReview";
import { existingImportCopy } from "./existing-import-copy";

const navigation = vi.hoisted(() => ({ bfcacheId: "_b_0_" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ bfcacheId: navigation.bfcacheId }) }));
vi.mock("./review-actions", () => ({ reviewExistingImportAction: vi.fn() }));

afterEach(() => {
  cleanup();
  navigation.bfcacheId = "_b_0_";
});

const gearHistory = "Tag,serviced_on\nTANK-1,2026-01-01\n";

function review() {
  return (
    <ExistingImportReview
      kind="gear"
      columns={{ gear: GEAR_IMPORT_COLUMNS }}
      aliases={GEAR_IMPORT_ALIASES}
      copy={existingImportCopy(staffTranslator("en-US"), "gear")}
    />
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

  navigation.bfcacheId = "_b_3_";
  rerender(review());

  expect(screen.queryByLabelText("1. Tag", { exact: true })).not.toBeInTheDocument();
});
