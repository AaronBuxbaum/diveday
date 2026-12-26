// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CertificationAgency } from "@/db/schema/core";
import { staffTranslator } from "@/i18n/staff-messages";
import { aLevelCard, aNitroxCard, aSpecialtyCard } from "@/test/cards";
import { aDiverProfile, aRentalFit } from "@/test/diver-profile";
import { CertificationsGroup } from "./CertificationsGroup";
import type { DiverProfile, Shop } from "./shared";
import "@/test/client-navigation";
import { aShop } from "@/test/shop";

// Every control in this group reaches a server action, and with it the whole
// Next server runtime. The suite is about what the group *says*, so they are
// stubbed rather than booted — the same call `WaiverGroup.test.tsx` makes.
vi.mock("../agency-check-actions", () => ({
  addAgencyListedCardsAction: vi.fn(),
  agencyCheckAction: vi.fn(),
}));
vi.mock("../card-actions", () => ({
  addCardAction: vi.fn(),
  clearDrysuitExperienceAction: vi.fn(),
  clearNoCertificationAction: vi.fn(),
  deleteCertificationAction: vi.fn(),
  deleteSpecialtyAction: vi.fn(),
  markCertifiedAction: vi.fn(),
  recordJuniorStatusAction: vi.fn(),
  recordDrysuitExperienceAction: vi.fn(),
  reviewAction: vi.fn(),
  reviewSpecialtyAction: vi.fn(),
}));

afterEach(cleanup);

const t = staffTranslator("en-US");
const SHOP = aShop({ timezone: "America/Cancun" });

function renderGroup(
  profile: DiverProfile,
  gap?: ComponentProps<typeof CertificationsGroup>["gap"],
  shop: Shop = SHOP,
) {
  return render(
    <CertificationsGroup
      diver={profile}
      shop={shop}
      shopSlug="blue-mantis"
      personId="person-1"
      locale="en-US"
      t={t}
      gap={gap}
      keptScope="blue-mantis.desk.person-1"
    />,
  );
}

function door() {
  return screen.getByTestId("diver-file-group-certifications").querySelector("summary");
}

/**
 * **The door says what this diver is certified to do.** It used to say whether
 * anything was waiting — a queue state the status ledger above already carries
 * with the fix beside it, answered on a row whose whole job is the one fact a
 * staffer opens a record for.
 */
describe("the certification records door", () => {
  it("asks the staffer to sight the junior or full card without a preselected answer", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          aLevelCard({
            id: "c1",
            agency: "naui",
            level: "open_water",
            status: "verified",
            identifier: "1234",
          }),
        ],
      }),
    );
    expect(screen.getByText(t("divers.certifications.juniorCardUnknown"))).toBeInTheDocument();
    const select = screen.getByLabelText(t("divers.certifications.juniorCardSelect"));
    expect(select).toHaveValue("");
    expect(select).toBeRequired();
  });
  it("names the agency and the level of every card on file", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          aLevelCard({
            id: "c1",
            agency: "padi",
            level: "open_water",
            status: "verified",
            identifier: "1234",
            selfDeclaredAt: null,
          }),
        ],
        nitroxCertifications: [
          aNitroxCard({
            id: "n1",
            agency: "padi",
            status: "verified",
            identifier: "5678",
            selfDeclaredAt: null,
          }),
        ],
      }),
    );

    expect(door()).toHaveTextContent("PADI Open Water · Nitrox");
  });

  it("always offers the add-a-card door, with or without a card on file", () => {
    renderGroup(aDiverProfile({ certifications: [] }));

    expect(screen.getByText("Add certification", { exact: true })).toBeInTheDocument();
  });

  /**
   * A claim the shop has never seen may not read on a closed door as though it
   * had. The phrase is the shared one (`shared.certificationSummary.selfDeclared`),
   * never a second spelling local to this group.
   */
  it("marks an unsighted self-declaration as unverified", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          aLevelCard({
            id: "c1",
            agency: "ssi",
            level: "advanced_open_water",
            status: "pending",
            identifier: null,
            declaredIdentifier: null,
            selfDeclaredAt: new Date("2026-08-01T10:00:00.000Z"),
          }),
        ],
      }),
    );

    expect(door()).toHaveTextContent("SSI Advanced Open Water — unverified");
    // Words first, tone second — the treatment `certificationSummaryUnchecked`
    // earns on every other surface that renders somebody's word for it.
    expect(screen.getByText(/SSI Advanced Open Water — unverified/)).toHaveClass(
      "text-warning-strong",
    );
  });

  /**
   * **A claimed certification** (glossary): hand-entered by staff, still
   * `pending`, and never satisfying readiness until somebody looks it up and
   * marks it certified. It read on the closed door as a plain agency and
   * level — the exact scan the self-declared phrase exists to stop, on a card
   * the shop has equally not seen.
   */
  it("marks a hand-entered card nobody has looked up as unverified", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          aLevelCard({
            id: "c1",
            agency: "padi",
            level: "rescue",
            status: "pending",
            identifier: "9001",
            selfDeclaredAt: null,
          }),
        ],
      }),
    );

    expect(door()).toHaveTextContent("PADI Rescue Diver — unverified");
    expect(screen.getByText(/PADI Rescue Diver — unverified/)).toHaveClass("text-warning-strong");
  });

  /**
   * An imported specialty card whose gate is still shut (H-20260725-two-findings-dive-domain,
   * `certificationCardRowState` → `imported_unconfirmed`). It stores
   * `verified`, so it read as a plain card the shop holds; the dive it
   * authorizes is waiting on one tap. The phrase is the badge's own words.
   */
  it("marks an imported card still waiting on a confirm", () => {
    renderGroup(
      aDiverProfile({
        specialtyCertifications: [
          aSpecialtyCard({
            id: "s1",
            agency: "padi",
            specialty: "deep",
            status: "verified",
            identifier: "4321",
            selfDeclaredAt: null,
            importedAt: new Date("2026-08-01T10:00:00.000Z"),
            reviewedAt: null,
          }),
        ],
      }),
    );

    expect(door()).toHaveTextContent("Deep — confirm to clear");
    expect(screen.getByText(/Deep — confirm to clear/)).toHaveClass("text-warning-strong");
  });

  /**
   * **The fact wraps between cards, never inside one** (pixel-craft class 8).
   * On a phone the door's fact takes a line of its own and wraps where the
   * width runs out, so "PADI Advanced Open Water · Deep — confirm to" ended
   * one line and a stray "clear" began the next, reading as the state of the
   * Nitrox card after it. Every space inside a card's phrase, and the one
   * before its separator, is a no-break space: the only place left to break
   * is after a "·".
   */
  it("keeps each card's phrase whole when the fact wraps", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          aLevelCard({
            id: "c1",
            agency: "padi",
            level: "advanced_open_water",
            status: "verified",
            identifier: "1234",
            selfDeclaredAt: null,
          }),
        ],
        specialtyCertifications: [
          aSpecialtyCard({
            id: "s1",
            agency: "padi",
            specialty: "deep",
            status: "verified",
            identifier: "4321",
            selfDeclaredAt: null,
            importedAt: new Date("2026-08-01T10:00:00.000Z"),
            reviewedAt: null,
          }),
        ],
        nitroxCertifications: [
          aNitroxCard({
            id: "n1",
            agency: "padi",
            status: "verified",
            identifier: "5678",
            selfDeclaredAt: null,
            importedAt: new Date("2026-08-01T10:00:00.000Z"),
            reviewedAt: null,
          }),
        ],
      }),
    );

    const fact = screen.getByText(/Deep — confirm to clear/);
    const text = fact.textContent ?? "";
    expect(text.replace(/\s+/g, " ")).toBe(
      "PADI Advanced Open Water · Deep — confirm to clear · Nitrox — confirm to clear",
    );
    const breaks = [...text].flatMap((char, index) => (char === " " ? [index] : []));
    expect(breaks).toHaveLength(2);
    for (const index of breaks) expect(text[index - 1], text).toBe("·");
  });

  /**
   * The asymmetry `certificationCardRowState` takes `kind` for: an imported
   * *level* card is genuinely valid on arrival, so its confirm is a nudge and
   * the door must not invent a gate the readiness engine does not enforce.
   */
  it("leaves an imported level card reading as the card the shop holds", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          aLevelCard({
            id: "c1",
            agency: "padi",
            level: "open_water",
            status: "verified",
            identifier: "1234",
            selfDeclaredAt: null,
            importedAt: new Date("2026-08-01T10:00:00.000Z"),
            reviewedAt: null,
          }),
        ],
      }),
    );

    expect(screen.getByText("PADI Open Water")).toHaveClass("text-muted");
  });

  it("says None on file when the record holds nothing", () => {
    renderGroup(aDiverProfile());
    expect(door()).toHaveTextContent(/Certification records\s*None on file/);
  });

  /**
   * A diver who has told the shop they hold no card said something; silence did
   * not. The two must not read alike on the door.
   */
  it("carries the diver’s own “not certified” statement instead", () => {
    renderGroup(
      aDiverProfile({
        person: {
          id: "person-1",
          fullName: "Priya Sharma",
          noCertificationDeclaredAt: new Date("2026-08-01T10:00:00.000Z"),
          noCertificationClearedAt: null,
          noCertificationClearedByPersonId: null,
        },
      }),
    );

    expect(door()).toHaveTextContent(t("shared.certificationSummary.notCertified"));
    expect(screen.getAllByText(t("shared.certificationSummary.notCertified"))[0]).toHaveClass(
      "text-warning-strong",
    );
  });

  it("leaves a door made only of cards the shop holds in quiet ink", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          aLevelCard({
            id: "c1",
            agency: "padi",
            level: "open_water",
            status: "verified",
            identifier: "1234",
            selfDeclaredAt: null,
          }),
        ],
      }),
    );

    expect(screen.getByText("PADI Open Water")).toHaveClass("text-muted");
  });

  /**
   * A bordered `danger` button stood on every row at rest, in the group a
   * staffer reads to decide whether somebody dives. Quiet ink, same act, same
   * undo.
   */
  it("keeps the row’s delete at ghost weight", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          aLevelCard({
            id: "c1",
            agency: "padi",
            level: "open_water",
            status: "verified",
            identifier: "1234",
            selfDeclaredAt: null,
          }),
        ],
      }),
    );

    const remove = screen.getByRole("button", { name: "Delete" });
    expect(remove).toHaveClass("text-danger");
    // The bordered `danger` variant's own marker, and the thing that made it
    // the loudest control in the group.
    expect(remove.className).not.toMatch(/border-danger/);
  });
});

/**
 * **A card gap is said by this row** (`splitDiverStatus`), with its departure.
 * The status sentence rides along only when the cards cannot say it: a Nitrox
 * card alone is still no level, and "Nitrox" in danger ink would read as a gas
 * problem.
 */
describe("a card gap on the certification records door", () => {
  const missingLevel = {
    kind: "certification" as const,
    tone: "danger" as const,
    sentence: { blocker: { code: "certification_missing" as const } },
    action: { labelKey: "divers.status.acts.addCard" as const, target: "add_card" as const },
    tripContext: {
      tripId: "trip-1",
      bookingId: "b1",
      startsAt: new Date("2026-10-09T11:30:00.000Z"),
    },
  };

  it("lets None on file speak for itself, in danger ink with the departure", () => {
    renderGroup(aDiverProfile(), missingLevel);
    expect(screen.getByText("None on file")).toHaveClass("text-danger");
    expect(door()).toHaveTextContent("Can’t board Fri, Oct 9 · 6:30 AM.");
    expect(door()).not.toHaveTextContent(t("shared.readiness.blockers.certificationMissing"));
    expect(screen.getByTestId("diver-file-group-certifications")).toHaveAttribute("open");
  });

  it("says why when a Nitrox card is all the diver holds", () => {
    renderGroup(
      aDiverProfile({
        nitroxCertifications: [
          aNitroxCard({
            id: "n1",
            agency: "padi",
            status: "verified",
            identifier: "5678",
            selfDeclaredAt: null,
          }),
        ],
      }),
      missingLevel,
    );
    expect(door()).toHaveTextContent(t("divers.file.notCertified"));
    expect(door()).not.toHaveTextContent(t("shared.readiness.blockers.certificationMissing"));
    expect(screen.getByText(t("divers.certifications.tripNeeds.card"))).toBeInTheDocument();
  });
});

/**
 * **"Check with SSI"** (market audit item 30, inside H-20261007-request-supported-c-card): beside a card that
 * is waiting for somebody, a plain link to the agency's own public lookup, in a
 * new tab. Never on a settled card, and never for an agency that publishes no
 * public lookup (PADI's is member-only).
 */
describe("the agency check link", () => {
  function card(agency: CertificationAgency, status: "pending" | "verified") {
    return aLevelCard({ id: `c-${agency}`, agency, status, identifier: "AB12345" });
  }

  it("links a pending SSI card to SSI's own diver check in a new tab", () => {
    renderGroup(aDiverProfile({ certifications: [card("ssi", "pending")] }));
    const link = screen.getByRole("link", { name: "Check with SSI" });
    expect(link).toHaveAttribute("href", "https://my.divessi.com/online_diver_check");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("links a pending specialty card under its own agency", () => {
    renderGroup(
      aDiverProfile({
        specialtyCertifications: [
          aSpecialtyCard({
            id: "s1",
            agency: "naui",
            specialty: "deep",
            status: "pending",
            identifier: "4321",
            selfDeclaredAt: null,
          }),
        ],
      }),
    );
    expect(screen.getByRole("link", { name: "Check with NAUI" })).toHaveAttribute(
      "href",
      "https://www.naui.org/services/verify-diver-certification/",
    );
  });

  it("draws nothing for a card already certified", () => {
    renderGroup(aDiverProfile({ certifications: [card("ssi", "verified")] }));
    expect(screen.queryByRole("link", { name: /Check with/ })).toBeNull();
  });

  it("draws nothing for an agency with no lookup", () => {
    renderGroup(aDiverProfile({ certifications: [card("raid", "pending")] }));
    expect(screen.getByText("AB12345")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Check with|Search the/ })).toBeNull();
  });

  it("names PADI's member sign-in before the staffer meets it", () => {
    renderGroup(aDiverProfile({ certifications: [card("padi", "pending")] }));
    expect(screen.getByRole("link", { name: "Check with PADI (member sign-in)" })).toHaveAttribute(
      "href",
      "https://pro.padi.com/",
    );
  });

  it("offers the CMAS portal as a search, not a verdict", () => {
    renderGroup(aDiverProfile({ certifications: [card("cmas", "pending")] }));
    expect(screen.getByRole("link", { name: "Search the CMAS portal" })).toHaveAttribute(
      "href",
      "https://portal.cmas.org/certifications",
    );
    expect(screen.queryByRole("link", { name: /Check with/ })).toBeNull();
  });
});

/**
 * **With the DiveDay extension in this browser** (H-20261008-cert-check-extension), the same words become
 * a button that checks the card on the agency's page. The extension is found by
 * the marker its content script sets; without it, everything above holds.
 */
describe("the agency check, with the extension", () => {
  function pending(agency: CertificationAgency, extra: Parameters<typeof aLevelCard>[0] = {}) {
    return aLevelCard({
      id: `c-${agency}`,
      agency,
      status: "pending",
      identifier: "AB12345",
      ...extra,
    });
  }

  function withExtension(run: () => void) {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    try {
      run();
    } finally {
      document.documentElement.removeAttribute("data-diveday-cert-check");
    }
  }

  it("turns the link into a button that checks the card", () => {
    withExtension(() => {
      renderGroup(aDiverProfile({ certifications: [pending("ssi")] }));
      expect(screen.getByRole("button", { name: "Check with SSI" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Check with SSI" })).toBeNull();
    });
  });

  it("keeps the link where the record lacks what the agency's form asks for", () => {
    withExtension(() => {
      // NAUI searches by birth date, and this diver has none on file.
      renderGroup(aDiverProfile({ certifications: [pending("naui")] }));
      expect(screen.getByRole("link", { name: "Check with NAUI" })).toBeInTheDocument();
    });
  });

  it("keeps the link for a PADI card with no birth date to search DiveChek by, and for a diver's unsighted claim", () => {
    withExtension(() => {
      renderGroup(
        aDiverProfile({
          certifications: [
            pending("padi"),
            pending("ssi", { selfDeclaredAt: new Date("2026-10-01T00:00:00Z") }),
          ],
        }),
      );
      expect(screen.queryByRole("button", { name: /Check with/ })).toBeNull();
      expect(
        screen.getByRole("link", { name: "Check with PADI (member sign-in)" }),
      ).toBeInTheDocument();
    });
  });

  it("offers a diver's own claim both the agency check and the sighting form", () => {
    withExtension(() => {
      const claim = { selfDeclaredAt: new Date("2026-10-01T00:00:00Z"), identifier: null };
      renderGroup(
        aDiverProfile({
          certifications: [pending("naui", claim)],
          person: { dateOfBirth: "1990-04-12" },
        }),
      );
      expect(screen.getByRole("button", { name: "Check with NAUI" })).toBeInTheDocument();
      expect(document.querySelector('[name="identifier"], [id*="sighted"]')).not.toBeNull();
    });
  });

  it("checks a PADI card with DiveChek when the diver's birth date is on file", () => {
    withExtension(() => {
      const profile = aDiverProfile({
        certifications: [pending("padi")],
        person: { dateOfBirth: "1990-04-12" },
      });
      renderGroup(profile, undefined, { ...SHOP, padiChecksEnabled: true });
      expect(screen.getByRole("button", { name: "Check with PADI" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Check with PADI/ })).toBeNull();
    });
  });

  it("keeps PADI's link, and offers no check, at a shop that has not turned PADI checks on", () => {
    withExtension(() => {
      const profile = aDiverProfile({
        certifications: [pending("padi"), pending("ssi")],
        person: { dateOfBirth: "1990-04-12" },
      });
      renderGroup(profile, undefined, { ...SHOP, padiChecksEnabled: false });
      expect(screen.queryByRole("button", { name: "Check with PADI" })).toBeNull();
      expect(
        screen.getByRole("link", { name: "Check with PADI (member sign-in)" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Check with SSI" })).toBeInTheDocument();
    });
  });

  it("names the agency on a card a check certified", () => {
    renderGroup(
      aDiverProfile({
        certifications: [
          pending("ssi", {
            status: "verified",
            reviewNote: "Priya Sharma · Open Water Diver",
            reviewedAt: new Date("2026-10-08T15:00:00Z"),
            reviewedByName: "Rae Owner",
            agencyCheckedAt: new Date("2026-10-08T15:00:00Z"),
          }),
        ],
      }),
    );
    expect(
      screen.getByText(/^Checked with SSI by Rae Owner on Thu,\sOct\s8\.$/),
    ).toBeInTheDocument();
    expect(screen.getByText("Priya Sharma · Open Water Diver")).toBeInTheDocument();
  });
});

/**
 * **A pending nitrox or specialty card gets the check too**, by
 * the same rule the action judges it by: a card with a number of its own, never
 * one a card sighting must confirm. Worded by kind, so a diver's level card and
 * nitrox card at one agency do not wear the same button.
 */
describe("the agency check on a nitrox or specialty card", () => {
  const nitroxCard = (extra: Parameters<typeof aNitroxCard>[0] = {}) =>
    aNitroxCard({ id: "n-1", agency: "ssi", status: "pending", identifier: "AB12345", ...extra });
  const deepCard = (extra: Parameters<typeof aSpecialtyCard>[0] = {}) =>
    aSpecialtyCard({
      id: "s-1",
      agency: "ssi",
      specialty: "deep",
      status: "pending",
      identifier: "AB12345",
      ...extra,
    });

  function withExtension(run: () => void) {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    try {
      run();
    } finally {
      document.documentElement.removeAttribute("data-diveday-cert-check");
    }
  }

  it("turns the agency's link into a button for each kind, worded by the card", () => {
    withExtension(() => {
      renderGroup(
        aDiverProfile({
          nitroxCertifications: [nitroxCard()],
          specialtyCertifications: [deepCard()],
        }),
      );
      expect(screen.getByRole("button", { name: "Check Nitrox with SSI" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Check Deep with SSI" })).toBeInTheDocument();
    });
  });

  it("keeps the plain link without the extension", () => {
    renderGroup(
      aDiverProfile({
        nitroxCertifications: [nitroxCard()],
        specialtyCertifications: [deepCard()],
      }),
    );
    expect(screen.getAllByRole("link", { name: "Check with SSI" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Check .* with SSI/ })).toBeNull();
  });

  it("states an unsighted nitrox declaration once and retains its sighting action", () => {
    renderGroup(
      aDiverProfile({
        nitroxCertifications: [nitroxCard({ selfDeclaredAt: new Date("2026-10-01T00:00:00Z") })],
      }),
    );
    expect(
      screen.getAllByText(t("divers.certifications.selfDeclaredLabel"), { exact: true }),
    ).toHaveLength(1);
    expect(screen.getByText(t("divers.certifications.sightCard"))).toBeInTheDocument();
  });

  it("offers no button on a card a sighting must confirm, or on a settled one", () => {
    withExtension(() => {
      renderGroup(
        aDiverProfile({
          nitroxCertifications: [
            // The diver's own tick, a card this shop issued, a listed card with no number, a settled one.
            nitroxCard({ id: "n-claim", selfDeclaredAt: new Date("2026-10-01T00:00:00Z") }),
            nitroxCard({ id: "n-settled", status: "verified", reviewedAt: new Date() }),
          ],
          specialtyCertifications: [
            deepCard({ id: "s-issued", issuedByShopAt: new Date("2026-10-01T00:00:00Z") }),
            deepCard({ id: "s-nonumber", identifier: null, listedFromCertificationId: "c-1" }),
          ],
        }),
      );
      expect(screen.queryByRole("button", { name: /Check .* with SSI/ })).toBeNull();
    });
  });
});

/**
 * **A card an agency check listed** (layer 3): its stamp says the note is the
 * agency's words, before and after Mark certified, and a card filed with no
 * number of its own is confirmed through the sighting.
 */
describe("a card an agency check listed", () => {
  function listed(extra: Parameters<typeof aNitroxCard>[0] = {}) {
    return aNitroxCard({
      id: "n-listed",
      agency: "sdi",
      status: "pending",
      identifier: "SDI-2002",
      reviewNote: "Lena Ortiz · Computer Nitrox Diver",
      listedFromCertificationId: "c-1",
      ...extra,
    });
  }

  it("says the words are the agency's page, whatever the card's state", () => {
    for (const status of ["pending", "verified"] as const) {
      renderGroup(aDiverProfile({ nitroxCertifications: [listed({ status })] }));
      expect(screen.getByText("Listed on SDI’s page.")).toBeInTheDocument();
      expect(screen.getByText("Lena Ortiz · Computer Nitrox Diver")).toBeInTheDocument();
      cleanup();
    }
    // A staffer's own note on a card no check listed claims no page.
    renderGroup(
      aDiverProfile({
        nitroxCertifications: [listed({ listedFromCertificationId: null })],
      }),
    );
    expect(screen.queryByText("Listed on SDI’s page.")).toBeNull();
  });

  it("asks for the card when the page showed no number for it", () => {
    renderGroup(
      aDiverProfile({
        nitroxCertifications: [listed({ identifier: null })],
      }),
    );
    expect(screen.getByText(t("divers.certifications.sightCard"))).toBeInTheDocument();
    cleanup();
    // With the number its own line showed, the ordinary one tap.
    renderGroup(aDiverProfile({ nitroxCertifications: [listed()] }));
    expect(screen.queryByText(t("divers.certifications.sightCard"))).toBeNull();
  });
});

/**
 * **Seen diving dry is staff-observed, never a card**. It sits
 * in this group beside the cards, says who recorded it, and leaves everything
 * the cards say untouched.
 */
describe("drysuit experience seen", () => {
  const seen = (overrides: Record<string, unknown> = {}) =>
    aDiverProfile({
      person: {
        id: "person-1",
        fullName: "Priya Sharma",
        noCertificationDeclaredAt: null,
        noCertificationClearedAt: null,
        noCertificationClearedByPersonId: null,
        drysuitExperienceSeenAt: new Date("2026-10-01T15:00:00Z"),
        drysuitExperienceSeenByPersonId: "staff-1",
        drysuitExperienceSeenNote: "Own DUI shell, three shore dives",
      },
      drysuitExperienceSeenByName: "Dana Reyes",
      rentalFit: aRentalFit({ divesDry: true }),
      ...overrides,
    });

  it("names who recorded it and labels it staff-observed, not a card", () => {
    renderGroup(seen());
    expect(screen.getByText(t("divers.certifications.drysuitSeenTitle"))).toBeInTheDocument();
    expect(
      screen.getByText(/Recorded by Dana Reyes on .*Staff-observed, not a drysuit card/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear" })).toBeInTheDocument();
    // Domain review A5: what they saw travels with who saw it.
    expect(screen.getByText(/Own DUI shell, three shore dives/)).toBeInTheDocument();
  });

  it("asks what was seen before recording it", () => {
    renderGroup(aDiverProfile({ rentalFit: aRentalFit({ divesDry: true }) }));
    const note = screen.getByRole("textbox", {
      name: t("divers.certifications.drysuitSeenNoteLabel"),
    });
    expect(note).toBeRequired();
    expect(note).toHaveAttribute("maxLength", "200");
  });

  it("never reads as a card: the door and the empty state are unchanged", () => {
    renderGroup(seen());
    expect(screen.getByText(t("divers.certifications.empty"))).toBeInTheDocument();
    expect(door()).not.toHaveTextContent(/drysuit/i);
  });

  it("offers the control only where the roster advisory would fire", () => {
    const unrecorded = (
      fit: Parameters<typeof aRentalFit>[0] | null,
      specialtyCertifications: ReturnType<typeof aSpecialtyCard>[] = [],
    ) => aDiverProfile({ rentalFit: fit && aRentalFit(fit), specialtyCertifications });

    renderGroup(unrecorded({ divesDry: true }));
    expect(
      screen.getByRole("button", { name: t("divers.certifications.recordDrysuitSeen") }),
    ).toBeInTheDocument();
    cleanup();

    renderGroup(unrecorded({ divesDry: false }));
    expect(
      screen.queryByRole("button", { name: t("divers.certifications.recordDrysuitSeen") }),
    ).toBeNull();
    cleanup();

    renderGroup(unrecorded(null));
    expect(
      screen.queryByRole("button", { name: t("divers.certifications.recordDrysuitSeen") }),
    ).toBeNull();
    cleanup();

    renderGroup(
      unrecorded({ divesDry: true }, [
        aSpecialtyCard({
          id: "s1",
          specialty: "drysuit",
          agency: "padi",
          status: "verified",
          importedAt: null,
          reviewedAt: null,
          selfDeclaredAt: null,
          identifier: "D1",
        }),
      ]),
    );
    expect(
      screen.queryByRole("button", { name: t("divers.certifications.recordDrysuitSeen") }),
    ).toBeNull();
    cleanup();

    // A drysuit card awaiting review: confirming it is the fix (domain review F4).
    renderGroup(
      unrecorded({ divesDry: true }, [
        aSpecialtyCard({
          id: "s2",
          specialty: "drysuit",
          agency: "padi",
          status: "pending",
          importedAt: null,
          reviewedAt: null,
          selfDeclaredAt: null,
          identifier: "D2",
        }),
      ]),
    );
    expect(
      screen.queryByRole("button", { name: t("divers.certifications.recordDrysuitSeen") }),
    ).toBeNull();
  });
});
