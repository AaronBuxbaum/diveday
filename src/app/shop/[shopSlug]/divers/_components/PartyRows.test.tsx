// @vitest-environment jsdom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { keptTypedKey } from "@/components/KeepTypedOnRefusal";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { STAFF_MESSAGES, staffTranslator } from "@/i18n/staff-messages";
import { PARTY_FORM, partyMemberField } from "@/lib/bookings/seat-party-form";
import { keysOf } from "@/lib/platform/typed-record";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { PartyRows } from "./PartyRows";

const staff = staffTranslator("en-US");

const SCOPE = "blue-mantis.p-desk";

function renderRows(restore: boolean) {
  return renderStaff(
    <form>
      <PartyRows keptScope={SCOPE} restore={restore} dobMax="2026-10-17" />
    </form>,
  );
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("PartyRows", () => {
  it("offers no press the page would lose before it is live", () => {
    const served = document.createElement("div");
    served.innerHTML = renderToString(
      <StaffIntlProvider
        locale="en-US"
        timeZone="America/New_York"
        namespaces={keysOf(STAFF_MESSAGES["en-US"])}
      >
        <PartyRows keptScope={SCOPE} restore={false} dobMax="2026-10-17" />
      </StaffIntlProvider>,
    );
    expect(served.querySelector("button")).toBeDisabled();
    renderRows(false);
    expect(screen.getByRole("button", { name: staff("divers.page.party.add") })).toBeEnabled();
  });

  it("asks each person what they are coming as, defaulting to Diver", async () => {
    renderRows(false);
    await userEvent.click(screen.getByRole("button", { name: staff("divers.page.party.add") }));
    expect(
      screen.getByRole("combobox", { name: staff("participants.roster.typeLabel") }),
    ).toHaveValue("diver");
  });

  it("asks each person for their own optional email and phone", async () => {
    const { container } = renderRows(false);
    await userEvent.click(screen.getByRole("button", { name: staff("divers.page.party.add") }));
    const email = screen.getByRole("textbox", { name: "Email" });
    const phone = screen.getByRole("textbox", { name: "Phone" });
    expect(email).toHaveAttribute("name", partyMemberField(1, "email"));
    expect(email).toHaveAttribute("type", "email");
    expect(email).not.toBeRequired();
    expect(phone).toHaveAttribute("name", partyMemberField(1, "phone"));
    expect(phone).not.toBeRequired();
    // A name is still the only thing a row needs.
    expect(container.querySelector('[name="member-1-name"]')).toBeRequired();
  });

  it("asks for a date of birth only once Under 18 is ticked", async () => {
    renderRows(false);
    await userEvent.click(screen.getByRole("button", { name: staff("divers.page.party.add") }));
    const dob = screen.getByLabelText(/Date of birth/);
    expect(dob).not.toBeVisible();
    await userEvent.click(screen.getByRole("checkbox", { name: /Under 18/ }));
    expect(dob).toBeVisible();
    expect(dob).toHaveAttribute("max", "2026-10-17");
  });

  it("puts each tick and type back on the same name after a refusal", async () => {
    window.sessionStorage.setItem(
      keptTypedKey(PARTY_FORM, SCOPE),
      JSON.stringify({
        at: Date.now(),
        fields: {
          [partyMemberField(1, "name")]: "Mia Lopez",
          [partyMemberField(1, "type")]: "snorkeler",
          [partyMemberField(1, "phone")]: "+1 305 555 0142",
          [partyMemberField(3, "name")]: "Leo Lopez",
          [partyMemberField(3, "email")]: "leo@lopez.test",
          [partyMemberField(3, "minor")]: "true",
          [partyMemberField(3, "dob")]: "2014-05-06",
        },
      }),
    );
    const { container } = renderRows(true);
    await waitFor(() =>
      expect(container.querySelector<HTMLInputElement>('[name="member-3-name"]')?.value).toBe(
        "Leo Lopez",
      ),
    );
    const field = (name: string) =>
      container.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
    expect(field(partyMemberField(1, "name"))?.value).toBe("Mia Lopez");
    expect(field(partyMemberField(1, "phone"))?.value).toBe("+1 305 555 0142");
    expect(field(partyMemberField(3, "email"))?.value).toBe("leo@lopez.test");
    expect(instance(field(partyMemberField(1, "minor")), HTMLInputElement).checked).toBe(false);
    expect(field(partyMemberField(1, "type"))?.value).toBe("snorkeler");
    expect(instance(field(partyMemberField(3, "minor")), HTMLInputElement).checked).toBe(true);
    expect(field(partyMemberField(3, "dob"))?.value).toBe("2014-05-06");
    expect(field(partyMemberField(3, "dob"))).toBeVisible();
    expect(field(partyMemberField(3, "type"))?.value).toBe("diver");
  });
});
