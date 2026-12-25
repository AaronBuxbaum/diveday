import { describe, expect, it } from "vitest";
import type { CertificationAgency } from "@/db/schema";
import { staffTranslator } from "@/i18n/staff-messages";
import { agencyCheckOutcomeText } from "./agency-check-outcome";
import { agencyCheckButtonText, agencyLinkLabel } from "./agency-check-words";

/** Domain review R4 (adversarial) 2: "nobody found" names what each agency was searched by. */
describe("the no-record words", () => {
  const noRecord = (locale: string, agency: CertificationAgency) =>
    agencyCheckOutcomeText(
      staffTranslator(locale),
      agency,
      { ok: true, verdict: "no_record" },
      null,
      "Lena Ortiz",
    );

  it("names what each agency was searched by, and sends a CMAS diver to their federation", () => {
    expect(noRecord("en-US", "tdi")).toBe("TDI has no match for this name and birth date.");
    expect(noRecord("en-US", "gue")).toBe("GUE has no match for this card number.");
    expect(noRecord("en-US", "naui")).toBe("NAUI has no match for this name and birth date.");
    expect(noRecord("en-US", "padi")).toBe("PADI has no match for this name and birth date.");
    expect(noRecord("en-US", "cmas")).toBe(
      "The CMAS portal doesn’t list this certification. Federations are still adding theirs, so ask the federation named on the card.",
    );
  });

  it("says the same in Spanish", () => {
    expect(noRecord("es-ES", "gue")).toContain("número de certificación");
    expect(noRecord("es-ES", "cmas")).toContain("federación");
  });
});

describe("what a check is called", () => {
  const t = staffTranslator("en-US");

  it("names the kind on a nitrox or specialty card's button", () => {
    expect(agencyCheckButtonText(t, "ssi")).toBe("Check with SSI");
    expect(agencyCheckButtonText(t, "ssi", "nitrox")).toBe("Check Nitrox with SSI");
  });

  it("warns of a member sign-in on the link, and not on the button", () => {
    expect(agencyLinkLabel(t, "padi")?.label).toContain("sign-in");
    expect(agencyCheckButtonText(t, "padi")).toBe("Check with PADI");
  });
});
