// @vitest-environment jsdom

import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { toEmail } from "@/lib/people/email";
import { router } from "@/test/client-navigation";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import type { PasteListState } from "../paste-list-actions";
import { PasteListPanel, withoutAddBand } from "./PasteListPanel";

const staff = staffTranslator("en-US");

/**
 * **Paste a list** ("Try it Saturday", item 1), the panel: read, preview with
 * a per-row on-file choice, add, and a result that names who was not added.
 */

const ON_FILE = "44444444-4444-4444-8444-444444444444";

const PREVIEW: PasteListState = {
  step: "preview",
  text: "Ana López\tana@example.com\nBen Ortiz",
  skipped: [
    { row: 3, text: "12" },
    { row: 4, text: "---" },
  ],
  duplicates: 0,
  rows: [
    {
      row: 1,
      fullName: "Ana López",
      email: toEmail("ana@example.com"),
      dropped: [],
      candidates: [
        {
          id: ON_FILE,
          fullName: "Ana López",
          email: "ana@example.com",
          phone: null,
          byContact: true,
        },
      ],
      choice: ON_FILE,
    },
    { row: 2, fullName: "Ben Ortiz", dropped: ["phone"], candidates: [], choice: "new" },
  ],
};

afterEach(cleanup);

function panel(
  action: (state: PasteListState | undefined, data: FormData) => Promise<PasteListState>,
) {
  renderStaff(<PasteListPanel action={action} choiceField="choice" maxRows={200} />);
}

describe("PasteListPanel", () => {
  it("previews what was read with each person's on-file choice, then posts the choices in order", async () => {
    const posted: FormData[] = [];
    const action = vi.fn(async (_state: PasteListState | undefined, data: FormData) => {
      posted.push(data);
      return posted.length === 1
        ? PREVIEW
        : ({
            step: "seated",
            outcomes: [
              {
                ok: true,
                row: 1,
                fullName: "Ana López",
                bookingId: "b1",
                reached: ["email"],
                held: false,
              },
              { ok: false, row: 2, fullName: "Ben Ortiz", reason: "trip_full" },
            ],
          } satisfies PasteListState);
    });
    panel(action);
    await userEvent.type(screen.getByLabelText(staff("trips.pasteList.listLabel")), "Ana López");
    await userEvent.click(screen.getByRole("button", { name: staff("trips.pasteList.read") }));

    expect(await screen.findByText("2 people to add")).toBeTruthy();
    // What was left out is shown as it was pasted, so staff can see nobody was lost.
    expect(screen.getByText("2 rows without a name left out")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getByText("---")).toBeTruthy();
    // Staff are told the list will be contacted before they add it.
    expect(screen.getByText(staff("trips.pasteList.linksGo"))).toBeTruthy();
    expect(screen.getByText(staff("trips.pasteList.droppedPhone"))).toBeTruthy();
    const who = instance(
      screen.getByRole("combobox", { name: "Who Ana López is" }),
      HTMLSelectElement,
    );
    expect(who.value).toBe(ON_FILE);
    expect(
      screen.getByRole("option", { name: "Ana López, on file (ana@example.com)" }),
    ).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Add 2 people" }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]?.get("step")).toBe("seat");
    expect(posted[1]?.get("list")).toBe(PREVIEW.text);
    expect(posted[1]?.getAll("choice")).toEqual([ON_FILE, "new"]);

    expect(await screen.findByText("1 person added")).toBeTruthy();
    expect(screen.getByText("1 not added")).toBeTruthy();
    expect(screen.getByTestId("paste-list-refused").textContent).toContain("the boat is full");

    window.history.replaceState(null, "", "/shop/blue-mantis/trips/t-1?phase=filling&add=1");
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    // Done closes the band by taking `add` off, which also draws the guest list again.
    expect(router.replace).toHaveBeenCalledWith("/shop/blue-mantis/trips/t-1?phase=filling", {
      scroll: false,
    });
    expect(screen.getByRole("button", { name: staff("trips.pasteList.read") })).toBeTruthy();
  });

  it("fills the box from a chosen CSV file", async () => {
    panel(vi.fn());
    const file = new File(["Name,Email\nAna López,ana@example.com"], "trip.csv", {
      type: "text/csv",
    });
    const input = instance(
      screen.getByLabelText(staff("trips.pasteList.chooseFile")),
      HTMLInputElement,
    );
    await userEvent.upload(input, file);
    await waitFor(() =>
      expect(
        instance(screen.getByLabelText(staff("trips.pasteList.listLabel")), HTMLTextAreaElement)
          .value,
      ).toContain("Ana López"),
    );
  });
});

describe("withoutAddBand", () => {
  it("takes only the add band off the address", () => {
    expect(withoutAddBand("https://x.test/shop/a/trips/t?add=1&request=r#add-a-booking")).toBe(
      "/shop/a/trips/t?request=r",
    );
    expect(withoutAddBand("https://x.test/shop/a/trips/t?add=1")).toBe("/shop/a/trips/t");
  });
});

describe("the panel's other answers", () => {
  const read = async () => {
    await userEvent.type(screen.getByLabelText("Names, emails, and phone numbers"), "Ana López");
    await userEvent.click(screen.getByRole("button", { name: "Read the list" }));
  };

  it("keeps the form and says why a list was refused", async () => {
    panel(vi.fn(async (): Promise<PasteListState> => ({ step: "refused", reason: "empty" })));
    await read();
    expect(await screen.findByTestId("paste-list-form")).toBeVisible();
    expect(
      await screen.findByText(staffTranslator("en-US")("trips.pasteList.refused.empty")),
    ).toBeTruthy();
  });

  it("says who is held and who was sent nothing", async () => {
    const seated = { ok: true, reached: [], held: false } as const;
    panel(
      vi.fn(
        async (): Promise<PasteListState> => ({
          step: "seated",
          outcomes: [
            { ...seated, row: 1, fullName: "Ana López", bookingId: "b1", held: true },
            { ...seated, row: 2, fullName: "Ben Ortiz", bookingId: "b2" },
          ],
        }),
      ),
    );
    await read();
    const t = staffTranslator("en-US");
    const result = await screen.findByTestId("paste-list-result");
    expect(result).toHaveTextContent(`Ana López · ${t("trips.pasteList.held")}`);
    expect(result).toHaveTextContent(`Ben Ortiz · ${t("trips.pasteList.nothingSent")}`);
    expect(screen.queryByTestId("paste-list-refused")).toBeNull();
  });
});
