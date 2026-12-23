// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STAFF_MESSAGES, staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { ExistingImportReview } from "./ExistingImportReview";
import { reviewExistingImportAction } from "./review-actions";
import "@/test/client-navigation";
import { instance } from "@/test/narrow";

vi.mock("./review-actions", () => ({ reviewExistingImportAction: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const t = staffTranslator("en-US");
const CHECK = t("gear.import.existing.review");
const IMPORT_ONE = `${t("gear.import.existing.submit")} (1)`;
const RESULT = t("gear.import.existing.result");
const columns = { gear: ["gear_label", "service_note"] };
function file(name: string, content: string) {
  const result = new File([content], name, { type: "text/csv" });
  Object.defineProperty(result, "text", { value: async () => content });
  return result;
}
async function pick(upload: File) {
  const input = instance(document.querySelector('input[type="file"]'), HTMLInputElement);
  await userEvent.upload(input, upload);
  await screen.findByRole("heading", { name: upload.name });
}

describe("existing import review generations", () => {
  it("renders one valid header row with each mapped column heading", async () => {
    const { container } = renderStaff(<ExistingImportReview kind="gear" columns={columns} />);
    await pick(file("headers.csv", "gear_label,service_note\nA,checked"));
    expect(container.querySelectorAll("thead tr tr")).toHaveLength(0);
    expect(container.querySelectorAll("thead > tr")).toHaveLength(1);
    expect(screen.getAllByRole("columnheader").map((heading) => heading.textContent)).toEqual([
      t("gear.import.existing.row"),
      t("gear.import.existing.outcome"),
      "gear_label",
      "service_note",
    ]);
    expect(container.querySelectorAll("tbody > tr")).toHaveLength(1);
  });
  it("requires explicit mapping of every column and resets a completed result for a new file", async () => {
    vi.mocked(reviewExistingImportAction)
      .mockResolvedValueOnce({ rows: [[{ rowNumber: 2, outcome: "create", issues: [] }]] })
      .mockResolvedValueOnce({
        completed: true,
        counts: { unitsCreated: 1 },
        rows: [[{ rowNumber: 2, outcome: "processed", issues: [] }]],
      });
    renderStaff(<ExistingImportReview kind="gear" columns={columns} />);
    await pick(file("first.csv", "Tag,service_note\nA,=formula()"));
    expect(screen.getByRole("button", { name: CHECK })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText("1. Tag"), "gear_label");
    await userEvent.click(screen.getByRole("button", { name: CHECK }));
    await userEvent.click(await screen.findByRole("button", { name: IMPORT_ONE }));
    await screen.findByText(RESULT);
    await pick(file("second.csv", "gear_label\nB"));
    expect(screen.queryByText(RESULT)).toBeNull();
    expect(screen.queryByRole("button", { name: IMPORT_ONE })).toBeNull();
    expect(screen.getByRole("button", { name: CHECK })).toBeEnabled();
  });
  it("shows the repeated gear outcome and its evidence after reviewing the same file again", async () => {
    vi.mocked(reviewExistingImportAction)
      .mockResolvedValueOnce({ rows: [[{ rowNumber: 2, outcome: "create", issues: [] }]] })
      .mockResolvedValueOnce({
        completed: true,
        counts: { unitsCreated: 1 },
        rows: [[{ rowNumber: 2, outcome: "processed", issues: [] }]],
      })
      .mockResolvedValueOnce({
        rows: [[{ rowNumber: 2, outcome: "duplicate", issues: ["service_already_recorded"] }]],
      });
    renderStaff(<ExistingImportReview kind="gear" columns={columns} />);
    await pick(file("service.csv", "gear_label\nCSV-REVIEW-REG"));
    await userEvent.click(screen.getByRole("button", { name: CHECK }));
    await userEvent.click(await screen.findByRole("button", { name: IMPORT_ONE }));
    await screen.findByText(RESULT);
    await pick(file("service.csv", "gear_label\nCSV-REVIEW-REG"));
    expect(screen.queryByText(RESULT)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: CHECK }));
    const row = await screen.findByRole("row", { name: /CSV-REVIEW-REG/ });
    const outcome = within(row).getAllByRole("cell")[1];
    // Playwright's exact text locator includes the issue paragraph in this cell.
    const repeated = t("gear.import.existing.duplicate");
    expect(outcome.textContent).toBe(
      `${repeated}${t("gear.import.existing.issues.service_already_recorded")}`,
    );
    expect(outcome).toHaveTextContent(repeated);
    expect(outcome).not.toHaveTextContent("service_already_recorded");
  });
  it("ignores a late review after selecting a different file", async () => {
    let resolve!: (value: Awaited<ReturnType<typeof reviewExistingImportAction>>) => void;
    vi.mocked(reviewExistingImportAction).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    renderStaff(<ExistingImportReview kind="gear" columns={columns} />);
    await pick(file("old.csv", "gear_label\nA"));
    await userEvent.click(screen.getByRole("button", { name: CHECK }));
    await pick(file("new.csv", "gear_label\nB"));
    resolve({ rows: [[{ rowNumber: 2, outcome: "create", issues: [] }]] });
    await waitFor(() => expect(screen.getByRole("button", { name: CHECK })).toBeEnabled());
    expect(screen.queryByRole("button", { name: IMPORT_ONE })).toBeNull();
    expect(screen.getByText("B")).toBeVisible();
  });
  it("exports only rows needing attention and makes the full preview keyboard reachable", async () => {
    vi.mocked(reviewExistingImportAction).mockResolvedValue({
      rows: [[{ rowNumber: 2, outcome: "skip", issues: ["bad_date"] }]],
    });
    renderStaff(<ExistingImportReview kind="gear" columns={columns} />);
    await pick(file("errors.csv", "gear_label,service_note\n=cmd(),bad"));
    await userEvent.click(screen.getByRole("button", { name: CHECK }));
    const link = await screen.findByRole("link", { name: t("gear.import.existing.correction") });
    expect(decodeURIComponent(link.getAttribute("href") ?? "")).toContain("'=cmd()");
    expect(
      screen.getByRole("region", { name: `${t("gear.import.existing.preview")}: errors.csv` }),
    ).toHaveAttribute("tabindex", "0");
  });
});

for (const [locale, guidance] of [
  ["en-US", "Enter the service date as YYYY-MM-DD."],
  ["es-ES", "Ingresa la fecha de servicio como AAAA-MM-DD."],
] as const) {
  it(`translates review diagnostics in ${locale} while retaining correction evidence`, async () => {
    vi.mocked(reviewExistingImportAction).mockResolvedValue({
      rows: [
        [
          {
            rowNumber: 2,
            outcome: "skip",
            issues: ["invalid_service_date", "unexpected_private_detail", "constructor", ""],
          },
        ],
      ],
    });
    const words = STAFF_MESSAGES[locale].gear.import.existing;
    renderStaff(<ExistingImportReview kind="gear" columns={columns} />, locale);
    await pick(file("dates.csv", "gear_label,service_note\nA,bad"));
    await userEvent.click(screen.getByRole("button", { name: words.review }));
    expect(await screen.findByText((text) => text.includes(guidance))).toBeVisible();
    const row = screen.getByRole("row", { name: /A bad/ });
    expect(row).toHaveTextContent(words.unknownIssue);
    expect(row).not.toHaveTextContent("invalid_service_date");
    expect(row).not.toHaveTextContent("unexpected_private_detail");
    const csv = decodeURIComponent(
      screen.getByRole("link", { name: words.correction }).getAttribute("href") ?? "",
    );
    expect(csv).toContain("invalid_service_date");
    expect(csv).toContain("unexpected_private_detail");
    expect(csv).toContain("A,bad");
  });
}

const ROW_PROBLEMS = [
  "assignment_missing_person",
  "assignment_missing_dates",
  "invalid_assignment_start",
  "invalid_assignment_end",
  "assignment_end_before_start",
  "missing_label",
  "invalid_purchase_date",
  "invalid_service_date",
  "invalid_due_date",
  "invalid_due_dives",
  "dives_need_date",
  "service_already_recorded",
  "assignment_unmatched_or_invalid",
  "assignment_already_recorded",
  "missing_name",
  "invalid_latitude",
  "invalid_longitude",
  "invalid_max_depth",
  "invalid_min_depth",
  "invalid_bottom_time",
  "invalid_route_zoom",
  "invalid_route_points",
  "route_without_zoom",
  "invalid_landmarks",
  "invalid_image_urls",
  "too_many_images",
  "unknown_difficulty",
  "unknown_tide_preference",
  "foreign_image_url",
  "invalid_deleted_at",
  "invalid_closure",
  "duplicate_in_file",
  "name_taken",
  "not_written",
  "site_not_restored",
  "missing_dive_site_id",
  "unknown_species",
  "invalid_position",
  "duplicate_species",
  "too_many_species",
] as const;

for (const locale of ["en-US", "es-ES"] as const) {
  it(`renders guidance for every supported diagnostic in ${locale}`, async () => {
    const words = STAFF_MESSAGES[locale].gear.import.existing;
    const issues = [...ROW_PROBLEMS];
    expect(Object.keys(words.issues).sort()).toEqual([...ROW_PROBLEMS].sort());
    vi.mocked(reviewExistingImportAction).mockResolvedValue({
      rows: [[{ rowNumber: 2, outcome: "skip", issues }]],
    });
    renderStaff(<ExistingImportReview kind="gear" columns={columns} />, locale);
    await pick(file("diagnostics.csv", "gear_label\nReview item"));
    await userEvent.click(screen.getByRole("button", { name: words.review }));
    const row = await screen.findByRole("row", { name: /Review item/ });
    await waitFor(() => expect(row).toHaveTextContent(words.issues.invalid_service_date));
    for (const [code, guidance] of Object.entries(words.issues)) {
      expect(guidance).not.toBe(code);
      expect(guidance.trim()).not.toBe("");
      expect(row).toHaveTextContent(guidance);
      expect(row).not.toHaveTextContent(code);
    }
    expect(row).not.toHaveTextContent(words.unknownIssue);
  });
}
