// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useActionState } from "react";
import { afterEach, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { CardSightingForm } from "./CardSightingForm";

afterEach(cleanup);
const t = staffTranslator("en-US");

/** `reviewAction` refuses a mistyped number and the page redraws the same form with the reason. */
function Page({ sent }: { sent: Record<string, FormDataEntryValue>[] }) {
  const [numberError, action] = useActionState(
    async (_last: string | undefined, form: FormData) => {
      sent.push(Object.fromEntries(form));
      return "That card number does not look right.";
    },
    undefined,
  );
  return (
    <CardSightingForm
      t={t}
      action={action}
      certificationId="card-1"
      claimedLevel="advanced_open_water"
      numberError={numberError}
    />
  );
}

it("keeps the agency and level read off the card when only the number is refused", async () => {
  const user = userEvent.setup();
  const sent: Record<string, FormDataEntryValue>[] = [];
  render(<Page sent={sent} />);
  const pick = (label: string) => screen.getByLabelText(label, { exact: false });
  await user.click(screen.getByText(t("divers.certifications.sightCard")));
  await user.selectOptions(pick(t("divers.certifications.agency")), "ssi");
  // The diver claimed Advanced; the card in the staffer's hand says Open Water.
  await user.selectOptions(pick(t("divers.certifications.sightCardLevel")), "open_water");
  await user.type(pick(t("divers.certifications.cardNumber")), "??");
  await user.click(screen.getByRole("button", { name: t("divers.certifications.markCertified") }));
  await screen.findByText("That card number does not look right.");

  // The staffer fixes the one field the page named.
  const number = pick(t("divers.certifications.cardNumber"));
  await user.clear(number);
  await user.type(number, "12345678");
  await user.click(screen.getByRole("button", { name: t("divers.certifications.markCertified") }));
  expect(sent[0]).toMatchObject({ sightedAgency: "ssi", sightedLevel: "open_water" });
  expect(sent[1]).toMatchObject({ sightedAgency: "ssi", sightedLevel: "open_water" });
});
