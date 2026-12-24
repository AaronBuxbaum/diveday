// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { ImportAssist } from "@/lib/records/import";
import { renderStaff } from "@/test/staff-intl";
import { previewContactImportAction } from "./actions";
import { ImportWizard } from "./ImportWizard";
import "@/test/client-navigation";

// The wizard's own server action — never invoked in this test, and its
// module pulls in the DB layer, so it's stubbed rather than imported for real.
vi.mock("./actions", () => ({
  importContactsAction: vi.fn(),
  previewContactImportAction: vi.fn(),
}));

afterEach(cleanup);

const t = staffTranslator("en-US");

const CSV = "full_name,email\nJane Diver,jane@example.com\n";

function chooseFile(input: HTMLElement, text: string, name = "contacts.csv") {
  const file = new File([text], name, { type: "text/csv" });
  return userEvent.upload(input, file);
}

describe("a row's issues", () => {
  it("names the column an issue is about, in the words the mapping table uses", async () => {
    // `src/lib/records/import/` emits codes and never words, so an issue that is about one column
    // carries the `ImportField` and the label is resolved here.
    renderStaff(
      <ImportWizard
        diversHref="/shop/blue-mantis/divers"
        intro="Upload contacts.csv"
        locale="en-US"
        timeZone="America/New_York"
      />,
    );

    const input = screen.getByLabelText(/choose csv file/i, { selector: "input" });
    await chooseFile(
      input,
      'full_name,wetsuit_size\nOverlong Olive,"Medium Large, long torso, prefers 5mm not 3mm"\n',
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          /Wetsuit size “Medium Large, long torso, prefers 5mm not 3mm” is too long/,
        ),
      ).toBeInTheDocument();
    });
  });
});

describe("bookings after today", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("says how many, names the old system, and lists each one with its date and trip", async () => {
    // The browser's today, read through the clock in the shop's zone: 03:00 UTC on Oct 23 is still
    // Oct 22 in Key Largo, so a booking on the 23rd has not sailed.
    vi.stubEnv("DIVEDAY_CLOCK", "2026-10-23T03:00:00Z");
    renderStaff(
      <ImportWizard
        diversHref="/shop/blue-mantis/divers"
        intro="Upload contacts.csv"
        sourceSystem="FareHarbor"
        locale="en-US"
        timeZone="America/New_York"
      />,
    );
    const input = screen.getByLabelText(/choose csv file/i, { selector: "input" });
    await chooseFile(
      input,
      [
        "customer_name,email,booking_date,tour_name,booking_id",
        "Hana Kobayashi,hana@example.com,2026-10-20,Two-tank Molasses Reef,FH-1",
        "Hana Kobayashi,hana@example.com,2026-10-23,Night dive Benwood,FH-2",
        "Sam Reed,sam@example.com,2026-11-14,Discover Scuba,FH-3",
      ].join("\n"),
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          t("settings.import.wizard.bookingsAfterToday", { count: 2, system: "FareHarbor" }),
        ),
      ).toBeInTheDocument();
    });
    const list = screen.getByRole("list", { name: /bookings are after today/i });
    expect(list).toHaveTextContent(/Oct\s23,\s2026 · Hana Kobayashi · Night dive Benwood/);
    expect(list).toHaveTextContent(/Nov\s14,\s2026 · Sam Reed · Discover Scuba/);
    expect(list).not.toHaveTextContent("Two-tank Molasses Reef");
  });

  it("says your old system when the page knows none", async () => {
    vi.stubEnv("DIVEDAY_CLOCK", "2026-10-23T03:00:00Z");
    renderStaff(
      <ImportWizard
        diversHref="/shop/blue-mantis/divers"
        intro="Upload contacts.csv"
        locale="en-US"
        timeZone="America/New_York"
      />,
    );
    await chooseFile(
      screen.getByLabelText(/choose csv file/i, { selector: "input" }),
      "customer_name,email,booking_date,tour_name\nHana,hana@example.com,2026-11-22,Reef\n",
    );
    await waitFor(() =>
      expect(
        screen.getByText(
          t("settings.import.wizard.bookingsAfterToday", {
            count: 1,
            system: t("settings.import.wizard.oldSystem"),
          }),
        ),
      ).toBeInTheDocument(),
    );
  });

  it("says nothing when every booking is today or earlier", async () => {
    vi.stubEnv("DIVEDAY_CLOCK", "2026-10-23T03:00:00Z");
    renderStaff(
      <ImportWizard
        diversHref="/shop/blue-mantis/divers"
        intro="Upload contacts.csv"
        locale="en-US"
        timeZone="America/New_York"
      />,
    );
    const input = screen.getByLabelText(/choose csv file/i, { selector: "input" });
    await chooseFile(
      input,
      "customer_name,email,booking_date,tour_name\nHana,hana@example.com,2026-10-22,Reef\n",
    );
    await waitFor(() =>
      expect(screen.getByText(t("settings.import.wizard.stats.diversInFile"))).toBeInTheDocument(),
    );
    expect(screen.queryByText(/after today/)).not.toBeInTheDocument();
  });
});

describe("a Claude mapping that comes back after the file changed", () => {
  it("is dropped, so the preview and the posted csv are the same file", async () => {
    let answer: (value: ImportAssist) => void = () => {};
    const map = vi.fn(
      (_csv: string) =>
        new Promise<ImportAssist>((resolve) => {
          answer = resolve;
        }),
    );
    const { container } = renderStaff(
      <ImportWizard
        diversHref="/shop/blue-mantis/divers"
        intro="Upload contacts.csv"
        locale="en-US"
        timeZone="America/New_York"
        assist={map}
      />,
    );
    const input = screen.getByLabelText(/choose csv file/i, { selector: "input" });
    const first = "full_name,email,Neopreno\nAna Old,ana@example.com,M\n";
    const second = "full_name,email,Neopreno\nBea New,bea@example.com,L\n";

    await chooseFile(input, first, "first.csv");
    await userEvent.click(
      await screen.findByRole("button", { name: t("assistsFront.import.map") }),
    );
    expect(map).toHaveBeenCalledWith(first);

    await chooseFile(input, second, "second.csv");
    await waitFor(() => expect(screen.getByText("Bea New")).toBeInTheDocument());

    answer({ headers: { Neopreno: "wetsuit_size" }, levels: {} });
    await waitFor(() =>
      expect(screen.queryByText(t("assistsFront.import.mapping"))).not.toBeInTheDocument(),
    );

    expect(screen.getByText("Bea New")).toBeInTheDocument();
    expect(screen.queryByText("Ana Old")).not.toBeInTheDocument();
    expect(container.querySelector<HTMLInputElement>('input[name="csv"]')?.value).toBe(second);
    expect(container.querySelector('input[name="assist"]')).toBeNull();
  });
});

describe("manual mapping without an assist", () => {
  it("rescues unknown customer headers, posts the same map as the preview, and resets it for another file", async () => {
    renderStaff(
      <ImportWizard
        diversHref="/shop/blue-mantis/divers"
        intro="Upload"
        locale="en-US"
        timeZone="America/New_York"
      />,
    );
    const input = screen.getByLabelText(/choose csv file/i, { selector: "input" });
    await chooseFile(input, "Guest,Mailbox\nLocal Diver,local@example.com");
    // unit-words-ok: the column of the CSV typed above
    await userEvent.selectOptions(await screen.findByLabelText("Guest"), "full_name");
    await userEvent.selectOptions(screen.getByLabelText("Mailbox"), "email");
    expect(screen.getByText("Local Diver")).toBeInTheDocument();
    expect(screen.getByText("local@example.com")).toBeInTheDocument();
    expect(document.querySelector<HTMLInputElement>('input[name="manual"]')?.value).toBe(
      '{"Guest":"full_name","Mailbox":"email"}',
    );
    expect(screen.getByText(t("settings.import.wizard.manualEvidenceNotice"))).toBeInTheDocument();
    await chooseFile(input, CSV, "corrected.csv");
    // unit-words-ok: the column of the CSV typed above
    await waitFor(() => expect(screen.queryByLabelText("Guest")).not.toBeInTheDocument());
    expect(document.querySelector('input[name="manual"]')).toBeNull();
    expect(screen.getByText("Jane Diver")).toBeInTheDocument();
  });
});

it("clears the old preview immediately while a corrected file is unreadable", async () => {
  renderStaff(
    <ImportWizard
      diversHref="/shop/blue-mantis/divers"
      intro="Upload"
      locale="en-US"
      timeZone="America/New_York"
    />,
  );
  const input = screen.getByLabelText(/choose csv file/i, { selector: "input" });
  await chooseFile(input, CSV);
  expect(await screen.findByText("Jane Diver")).toBeInTheDocument();
  const unreadable = new File(["unreadable"], "corrected.csv", { type: "text/csv" });
  Object.defineProperty(unreadable, "text", {
    value: () => Promise.reject(new Error("read failed")),
  });
  await userEvent.upload(input, unreadable);
  await waitFor(() => expect(screen.queryByText("Jane Diver")).not.toBeInTheDocument());
  expect(document.querySelector('input[name="csv"]')).toBeNull();
  expect(await screen.findByText(t("settings.import.wizard.fileReadFailed"))).toBeInTheDocument();
});

it("drops a roster snapshot that finishes after the file changes", async () => {
  let resolve!: (value: Awaited<ReturnType<typeof previewContactImportAction>>) => void;
  vi.mocked(previewContactImportAction).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  renderStaff(
    <ImportWizard
      diversHref="/shop/blue-mantis/divers"
      intro="Upload"
      locale="en-US"
      timeZone="America/New_York"
    />,
  );
  const input = screen.getByLabelText(/choose csv file/i, { selector: "input" });
  await chooseFile(input, CSV);
  await userEvent.click(
    screen.getByRole("button", { name: t("settings.import.wizard.checkMatches") }),
  );
  await chooseFile(input, "full_name,email\nOther Diver,other@example.com", "other.csv");
  resolve({ status: "ready", rows: [{ rowNumber: 1, outcome: "update" }] });
  await waitFor(() => expect(screen.getByText("Other Diver")).toBeInTheDocument());
  expect(screen.queryByText(t("settings.import.wizard.outcomes.update"))).not.toBeInTheDocument();
});

it("offers roster conflict rows for correction and excludes them from the submit count", async () => {
  vi.mocked(previewContactImportAction).mockResolvedValueOnce({
    status: "ready",
    rows: [{ rowNumber: 1, outcome: "conflict" }],
  });
  renderStaff(
    <ImportWizard
      diversHref="/shop/blue-mantis/divers"
      intro="Upload"
      locale="en-US"
      timeZone="America/New_York"
    />,
  );
  await chooseFile(screen.getByLabelText(/choose csv file/i, { selector: "input" }), CSV);
  await userEvent.click(
    screen.getByRole("button", { name: t("settings.import.wizard.checkMatches") }),
  );
  await screen.findByText(t("settings.import.wizard.outcomes.conflict"));
  expect(
    screen.getByRole("button", { name: t("settings.import.wizard.submit", { count: 0 }) }),
  ).toBeDisabled();
  const link = screen.getByRole("link", { name: t("settings.import.wizard.recoveryDownload") });
  expect(decodeURIComponent(link.getAttribute("href") ?? "")).toContain("manual_identity_conflict");
});
