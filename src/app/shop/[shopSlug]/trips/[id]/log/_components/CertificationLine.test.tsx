// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { IncidentCertificationEvidence } from "@/lib/safety/incident-export-document";
import { instance } from "@/test/narrow";
import { CertificationLine } from "./CertificationLine";

/**
 * One line of the departure log's certification evidence. The *facts* on it
 * are the incident export's (`src/lib/safety/incident-export.test.ts`); this pins how
 * the line sets them, on the one document a shop hands an insurer.
 */

afterEach(cleanup);

const t = staffTranslator("en-US");
const WHEN = "Jul 21, 2026, 7:05 AM EDT";

function evidence(overrides: Partial<IncidentCertificationEvidence> = {}) {
  return {
    kind: "level",
    agency: "padi",
    level: "open_water",
    specialty: null,
    identifier: "PADI-12-3456",
    status: "verified",
    reviewedAt: "2026-07-21T11:05:00.000Z",
    reviewedByName: "Keiko Tanaka",
    imported: false,
    selfDeclared: false,
    ...overrides,
  } satisfies IncidentCertificationEvidence;
}

function renderLine(card: IncidentCertificationEvidence, translator = t) {
  const { container } = render(
    <p>
      <CertificationLine
        t={translator}
        card={card}
        agencyText={(agency) => agency.toUpperCase()}
        dateTime={() => WHEN}
      />
    </p>,
  );
  return instance(container.firstElementChild, HTMLElement);
}

describe("the card number", () => {
  /**
   * Four of eighteen certification lines split their number at a hyphen on a
   * phone — "PADI-12-" on one line and "3456" on the next — on the document an
   * investigator reads a number aloud from (K-355, DEPARTURE-4-05). The number
   * is set whole, the rule the emergency phone already takes,
   * and never rewritten with non-breaking hyphens: a copied number has to
   * match the card.
   */
  it("is set whole, in a span that does not wrap", () => {
    const line = renderLine(evidence());
    const number = [...line.querySelectorAll("span")].find(
      (span) => span.textContent === "PADI-12-3456",
    );
    expect(number, "the number has a span of its own").toBeTruthy();
    expect(number).toHaveClass("whitespace-nowrap");
  });

  it("reads exactly as the message says", () => {
    // Character for character: the line sets the message, it never rewrites
    // it. The no-break space before each separator is the bundle's own (see
    // "the line's separators" below).
    const message = t("incidentExport.certLevelLine", {
      agency: "PADI",
      level: t("shared.readiness.certificationLevels.open_water"),
      identifier: "PADI-12-3456",
    });
    const text = renderLine(evidence()).textContent ?? "";
    expect(text.startsWith(message)).toBe(true);
  });

  it("decides number or no number exactly as the log did before the number was set whole", () => {
    // Only a missing number (`null`) is stated as missing; whatever string the
    // record holds is printed as held. Setting the number in its own span was
    // a typesetting change, not a change to what the evidentiary document
    // says. Whether an empty string should read as a missing number is the
    // incident export's question (its "absence is stated" rule), answered
    // where the evidence is built, not by this span.
    for (const identifier of ["PADI-12-3456", ""]) {
      const message = t("incidentExport.certLevelLine", {
        agency: "PADI",
        level: t("shared.readiness.certificationLevels.open_water"),
        identifier,
      });
      // The message, then the status's separator: nothing in between.
      const text = renderLine(evidence({ identifier })).textContent ?? "";
      expect(text.startsWith(`${message}\u00a0· `), JSON.stringify(identifier)).toBe(true);
    }
  });

  it("leaves the no-number phrase free to wrap, since it is words and not a number", () => {
    const line = renderLine(evidence({ identifier: null, status: "pending", selfDeclared: true }));
    expect(line).toHaveTextContent(t("incidentExport.certNoNumber"));
    expect(line).toHaveTextContent(t("incidentExport.certSelfDeclaredTag"));
    expect(line.querySelector(".whitespace-nowrap")).toBeNull();
  });
});

describe("the line's separators", () => {
  /**
   * Every " · " on the line was breakable on both sides, so a wrap could put
   * the dot at the start of the next line: at 390 Lena ×2, June, Nadia and
   * Ines led a line with "· Certified" or "· Pending review", while other
   * rows ended theirs with it (K-552, DEPARTURE-4-48). A no-break space before
   * each dot keeps it with what it follows, so a line can only break after one:
   * the component's own joins spell it, and the messages' joins carry it in
   * the bundles, where a translator sees it, rather than having it patched in
   * after translation.
   */
  for (const locale of ["en-US", "es-ES"] as const) {
    for (const [label, card] of [
      ["a verified, imported card", evidence({ imported: true })],
      [
        "a self-declared card",
        evidence({ identifier: null, status: "pending", selfDeclared: true }),
      ],
      ["a specialty card", evidence({ kind: "specialty", level: null, specialty: "deep" })],
      ["a nitrox card", evidence({ kind: "nitrox", level: null })],
    ] as const) {
      it(`glue every dot to what comes before it (${label}, ${locale})`, () => {
        const text = renderLine(card, staffTranslator(locale)).textContent ?? "";
        const dots = [...text.matchAll(/·/g)];
        expect(dots.length, "the line has separators to check").toBeGreaterThanOrEqual(3);
        for (const dot of dots) {
          expect(text[(dot.index ?? 0) - 1], `before the dot at ${dot.index}`).toBe("\u00a0");
        }
      });
    }
  }
});
