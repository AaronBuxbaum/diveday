import { describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import {
  agencyCheckAnswered,
  agencyCheckEvidence,
  agencyCheckFailure,
  agencyCheckForm,
  agencyCheckLink,
  agencyCheckMatchedText,
  agencyCheckMissedName,
  agencyCheckOutcome,
  agencyCheckOutcomeText,
  agencyCheckSendsToAgency,
  PADI_SIGN_IN_URL,
} from "./agency-check-outcome";

const t = staffTranslator("en-US");

const say = (
  result: Parameters<typeof agencyCheckOutcomeText>[2],
  failure: Parameters<typeof agencyCheckOutcomeText>[3] = null,
) => agencyCheckOutcomeText(t, "ssi", result, failure, "Lena Ortiz");

describe("agencyCheckOutcome", () => {
  /**
   * The extension came back with no page (it timed out, or could not fill the agency's form): that
   * is the page, said as the page, and it counts toward the two in a row that stop a "Check all".
   */
  it("reads the extension's silence as a page it could not read, whatever came before", () => {
    for (const reason of ["fill_failed", "timeout", "tab_failed"] as const) {
      expect(agencyCheckFailure(reason)).toBe("page");
    }
    expect(agencyCheckOutcome(null, "page")).toBe("unreadable");
    expect(say(null, "page")).toBe("Couldn’t read SSI’s page.");
    expect(agencyCheckOutcome({ ok: true, verdict: "match", effect: "certified" }, "page")).toBe(
      "unreadable",
    );
  });

  /**
   * A captcha, a changed page and an agency this copy of the extension does not check each have
   * their own sentence and send the staffer to the agency's own page, and to a "Check all" each
   * leaves that agency's other cards.
   */
  it("says a captcha, a changed page and an unchecked agency in their own words, with the agency's link", () => {
    for (const reason of ["captcha", "page_changed", "unsupported"] as const) {
      expect(agencyCheckFailure(reason)).toBe(reason);
      expect(agencyCheckOutcome(null, reason)).toBe(reason);
      expect(agencyCheckSendsToAgency(null, reason)).toBe(true);
    }
    expect(say(null, "captcha")).toBe("SSI is asking if you’re human. Check on its page.");
    expect(say(null, "page_changed")).toBe("SSI’s page has changed. Check on its page.");
    expect(say(null, "unsupported")).toBe(
      "This copy of the extension doesn’t check SSI. Update it.",
    );
    expect(agencyCheckSendsToAgency(null, "page")).toBe(false);
    expect(agencyCheckSendsToAgency(null, "signed_out")).toBe(false);
  });

  /**
   * DiveDay's own server did not answer: the card may or may not have been written, so the staffer
   * is told to reload, never that the agency's page could not be read.
   */
  it("tells the staffer to reload when DiveDay itself did not answer", () => {
    expect(agencyCheckOutcome(null, "transport")).toBe("transport");
    expect(say(null, "transport")).toBe(
      "DiveDay didn’t answer. Reload to see where this certification stands.",
    );
  });

  it("tells a signed-out staffer to sign in, never that the page could not be read", () => {
    expect(agencyCheckFailure("signed_out")).toBe("signed_out");
    expect(agencyCheckOutcome(null, "signed_out")).toBe("signed_out");
    expect(say(null, "signed_out")).toBe("Sign in to the PADI Pros’ Site first, then check again.");
  });

  /** One diver the page does not show cleanly is that diver's: named, with the page to open. */
  it("names the diver when the agency's page came back but did not show them", () => {
    expect(say({ ok: true, verdict: "unreadable" })).toBe(
      "Couldn’t find Lena Ortiz on SSI’s page. Open it and look.",
    );
  });

  it("leaves a page listing several divers for the staffer, in its own words", () => {
    expect(agencyCheckOutcome({ ok: true, verdict: "several_records" }, null)).toBe(
      "several_records",
    );
    expect(say({ ok: true, verdict: "several_records" })).toBe(
      "SSI lists more than one diver by this name.",
    );
  });

  it("says a namesake, a limited card and a junior under 15 in their own words", () => {
    expect(say({ ok: true, verdict: "namesake" })).toBe(
      "SSI shows a diver by this name, but not with this birth date or card number.",
    );
    expect(say({ ok: true, verdict: "limited_card", evidence: "x" })).toBe(
      "SSI shows a Junior or limited card.",
    );
    expect(say({ ok: true, verdict: "junior_under_15", evidence: "x" })).toBe(
      "SSI shows a Junior card. Under 15, record it by hand.",
    );
    expect(agencyCheckOutcome({ ok: true, verdict: "namesake" }, null)).toBe("namesake");
  });

  /** A namesake is another person: none of their words are shown. */
  it("shows the agency's words only about this diver", () => {
    expect(agencyCheckEvidence({ ok: true, verdict: "namesake" })).toBeNull();
    expect(agencyCheckEvidence({ ok: true, verdict: "limited_card", evidence: "Lena" })).toBe(
      "Lena",
    );
    expect(agencyCheckEvidence({ ok: true, verdict: "match", effect: "certified" })).toBeNull();
    expect(agencyCheckAnswered({ ok: true, verdict: "namesake" })).toBe(true);
    expect(agencyCheckAnswered({ ok: true, verdict: "match", effect: "certified" })).toBe(false);
    expect(agencyCheckAnswered({ ok: true, verdict: "undone" })).toBe(false);
    expect(agencyCheckAnswered({ ok: false, reason: "invalid" })).toBe(false);
  });

  it("reads each verdict as the queue sees it", () => {
    expect(agencyCheckOutcome(null, null)).toBeNull();
    expect(agencyCheckOutcome({ ok: true, verdict: "match", effect: "certified" }, null)).toBe(
      "certified",
    );
    expect(agencyCheckOutcome({ ok: true, verdict: "match", effect: "confirmed" }, null)).toBe(
      "confirmed",
    );
    expect(
      agencyCheckOutcome({ ok: true, verdict: "level_unconfirmed", evidence: "x" }, null),
    ).toBe("level_unconfirmed");
    expect(agencyCheckOutcome({ ok: true, verdict: "no_record" }, null)).toBe("no_record");
    expect(agencyCheckOutcome({ ok: true, verdict: "unreadable" }, null)).toBe("unreadable");
    expect(agencyCheckOutcome({ ok: false, reason: "invalid" }, null)).toBe("refused");
    expect(agencyCheckOutcome({ ok: true, verdict: "undone" }, null)).toBeNull();
  });

  it("says nothing beside a match or an undo: the card says it", () => {
    expect(say({ ok: true, verdict: "match", effect: "certified" })).toBeNull();
    expect(say({ ok: true, verdict: "undone" })).toBeNull();
    expect(say({ ok: false, reason: "not-undoable" })).toBe(t("divers.notices.cardUndoFailed"));
    expect(say({ ok: false, reason: "invalid" })).toBe(t("divers.notices.invalid"));
  });

  it("words a match by what it did: certified a pending card, or confirmed an imported one", () => {
    expect(
      agencyCheckMatchedText({ ok: true, verdict: "match", effect: "certified" }, t, "ssi"),
    ).toBe("SSI shows this certification. Marked certified.");
    expect(
      agencyCheckMatchedText({ ok: true, verdict: "match", effect: "confirmed" }, t, "ssi"),
    ).toBe("SSI shows this certification. Confirmed.");
  });
});

describe("agencyCheckForm", () => {
  it("posts the card and the page's words, and nothing else", () => {
    const form = agencyCheckForm("card-1", "page");
    expect([...form.keys()].sort()).toEqual(["certificationId", "pageText"]);
    expect(form.get("certificationId")).toBe("card-1");
    expect(form.get("pageText")).toBe("page");
  });

  it("asks a Check all card's post to leave the refresh to the end of the run", () => {
    const form = agencyCheckForm("card-1", "page", { refreshLater: true });
    expect(form.get("refresh")).toBe("later");
  });
});

/** A nitrox or specialty card's check words "not this certification", never "not at this level". */
describe("a nitrox or specialty card's check", () => {
  it("says the diver is there and the certification is not", () => {
    const result = {
      ok: true,
      verdict: "level_unconfirmed",
      evidence: "Lena Ortiz",
      listedCard: true,
    } as const;
    expect(say(result)).toBe("SSI found this diver, but not this certification.");
    expect(say({ ...result, listedCard: undefined })).toBe(
      "SSI found this diver, but not at this level.",
    );
  });

  it("posts the table the card is in, and nothing for a level card", () => {
    expect(agencyCheckForm("card-1", "page", { cardType: "nitrox" }).get("cardType")).toBe(
      "nitrox",
    );
    expect(agencyCheckForm("card-1", "page").has("cardType")).toBe(false);
  });
});

describe("a check the browser stopped", () => {
  /** extension-certs-04, -07: the browser's state, said as the browser's, never the agency's page. */
  it("says Chrome keeps the extension off the site, and that it was updated", () => {
    expect(agencyCheckFailure("no_access")).toBe("no_access");
    expect(agencyCheckFailure("extension_reloaded")).toBe("extension_reloaded");
    expect(say(null, "no_access")).toBe(
      "Chrome keeps the extension off SSI’s site. Turn it on in Extensions, DiveDay certification check, Details, Site access.",
    );
    expect(say(null, "extension_reloaded")).toBe("The extension was updated. Reload this page.");
    expect(agencyCheckOutcome(null, "extension_reloaded")).toBe("extension_reloaded");
    expect(agencyCheckOutcome(null, "no_access")).toBe("no_access");
  });

  /** extension-certs-08: "Sign in to PADI" goes where PADI signs a staffer in. */
  it("links a signed-out check to PADI's sign-in, and every other one to the agency", () => {
    const agency = { href: "https://www.naui.org/x", label: "Check with NAUI" };
    expect(agencyCheckLink("signed_out", agency, t)).toEqual({
      href: PADI_SIGN_IN_URL,
      label: "Sign in to PADI",
    });
    expect(agencyCheckLink("page", agency, t)).toEqual(agency);
    expect(agencyCheckLink(null, agency, t)).toEqual(agency);
  });

  it("offers another spelling only when the page did not find this name", () => {
    expect(agencyCheckMissedName({ ok: true, verdict: "no_record" })).toBe(true);
    expect(agencyCheckMissedName({ ok: true, verdict: "namesake" })).toBe(true);
    expect(agencyCheckMissedName({ ok: true, verdict: "several_records" })).toBe(false);
    expect(agencyCheckMissedName(null)).toBe(false);
  });
});
