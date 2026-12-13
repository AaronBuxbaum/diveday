import { describe, expect, it } from "vitest";
import { prepareContactImport } from "@/test/import-fixture";

describe("prepareContactImport — safety rules", () => {
  it("imports a card as verified-and-flagged, carrying the row's source label", () => {
    const csv = [
      "full_name,certification_agency,certification_level,certification_number,prior_shop",
      "Jacques Cousteau,PADI,Rescue Diver,RES-42,Calypso Divers",
    ].join("\n");
    const [row] = prepareContactImport(csv).rows;
    // The prepared card carries the prior-shop provenance; the DB write lands it
    // `verified` + flagged imported (see src/features/records/import/store.test.ts).
    expect(row.cert).toEqual({
      agency: "padi",
      level: "rescue",
      identifier: "RES-42",
      sourceLabel: "Calypso Divers",
      status: "verified",
    });
    expect(row.issues.some((i) => i.code === "cert_imported_verified")).toBe(true);
  });

  it("imports a card with a null source label when the row names no prior shop", () => {
    const csv =
      "full_name,certification_agency,certification_level,certification_number\nMarie Tharp,PADI,Open Water,OW-7";
    const [row] = prepareContactImport(csv).rows;
    expect(row.cert).toEqual({
      agency: "padi",
      level: "open_water",
      identifier: "OW-7",
      sourceLabel: null,
      status: "verified",
    });
  });

  it("never fabricates a card number: a level with no number imports no card", () => {
    const csv = "full_name,certification_level\nMarie Tharp,Open Water";
    const [row] = prepareContactImport(csv).rows;
    expect(row.cert).toBeNull();
    expect(row.issues.some((i) => i.level === "warning" && i.code === "level_no_card_number")).toBe(
      true,
    );
  });

  it("declines a technical rating and says why, rather than importing a nearby rung", () => {
    // "or just show that it didn't import and why" — the row imports the diver,
    // no card, and the note names the reason in the shop's own terms.
    const csv =
      "full_name,certification_agency,certification_level,certification_number\nTec Tina,TDI,Advanced Nitrox,AN-88";
    const [row] = prepareContactImport(csv).rows;
    expect(row.action).toBe("import");
    expect(row.cert).toBeNull();
    expect(row.specialties).toEqual([]);
    expect(row.issues.some((i) => i.level === "warning" && i.code === "level_is_technical")).toBe(
      true,
    );
    // Specifically not the old outcome: no Advanced Open Water card (or any
    // card) ever got imported for this row.
    expect(
      row.issues.some(
        (i) => i.code === "cert_imported_verified" || i.code === "cert_imported_pending",
      ),
    ).toBe(false);
  });

  it("leaves an unrecognized level for a human, importing the person anyway", () => {
    // "Master Scuba Diver" is a real PADI recognition and perfectly recreational,
    // it just isn't a rung DiveDay gates on — so it gets the generic note. (This
    // case used "Tec 40", which now gets the more specific technical-rating note.)
    const csv =
      "full_name,certification_level,certification_number\nEugenie Clark,Master Scuba Diver,MSD-40";
    const [row] = prepareContactImport(csv).rows;
    expect(row.action).toBe("import");
    expect(row.cert).toBeNull();
    expect(row.issues.some((i) => i.code === "level_not_gated")).toBe(true);
  });

  it("maps an unknown agency to 'other' rather than dropping the card", () => {
    // The enum is not exhaustive and never will be (SEI, ANDI, ACUC, PSAI and
    // NASE are all still out), so the card still has to land — under "other"
    // rather than being thrown away, which is the behaviour this test has
    // always been about. (It used to say CMAS, then BSAC, then IANTD; all three
    // are real values now — see below.)
    const csv =
      "full_name,certification_agency,certification_level,certification_number\nSylvia Earle,SEI,Divemaster,DM-9";
    const [row] = prepareContactImport(csv).rows;
    expect(row.cert).toMatchObject({ agency: "other", level: "divemaster" });
  });

  it("records a CMAS, RAID, GUE or BSAC card under its own agency (DOM-L1)", () => {
    // These four were absent from the enum, so an import filed an honest card
    // under "other" and the shop lost which agency issued it. Recording only —
    // nothing about admission or readiness reads the agency.
    const agencyOf = (name: string) =>
      prepareContactImport(
        `full_name,certification_agency,certification_level,certification_number\nA Diver,${name},Open Water,OW-1`,
      ).rows[0]?.cert?.agency;

    expect(agencyOf("CMAS")).toBe("cmas");
    expect(agencyOf("RAID")).toBe("raid");
    expect(agencyOf("GUE")).toBe("gue");
    expect(agencyOf("BSAC")).toBe("bsac");
    // And the agencies that already resolved still resolve to the same value —
    // the new names were appended after them, never inserted ahead.
    expect(agencyOf("PADI Open Water")).toBe("padi");
    expect(agencyOf("SDI")).toBe("sdi");
    // Real cell shapes: the separator is not always a space.
    expect(agencyOf("CMAS***")).toBe("cmas");
    expect(agencyOf("SDI/TDI")).toBe("sdi");
  });

  it("records a Cavern card from NSS-CDS, NACD or IANTD under its own agency (#2091)", () => {
    // Most Florida cavern cards come from these three, and Cavern gates a
    // springs site. Filed as "other", the staffer at the desk cannot find the
    // card in the issuer's own records.
    const cavernFrom = (agency: string) =>
      prepareContactImport(
        `full_name,certification_agency,certification_level,certification_number\nSpring Sue,${agency},Cavern Diver,CV-1`,
      ).rows[0]?.specialties[0];

    expect(cavernFrom("NSS-CDS")).toMatchObject({ agency: "nss_cds", specialty: "cavern" });
    expect(cavernFrom("NSS CDS")).toMatchObject({ agency: "nss_cds", specialty: "cavern" });
    expect(cavernFrom("NSSCDS")).toMatchObject({ agency: "nss_cds", specialty: "cavern" });
    expect(cavernFrom("NSS Cave Diving Section")).toMatchObject({ agency: "nss_cds" });
    expect(cavernFrom("NACD")).toMatchObject({ agency: "nacd", specialty: "cavern" });
    expect(cavernFrom("National Association for Cave Diving")).toMatchObject({ agency: "nacd" });
    expect(cavernFrom("IANTD")).toMatchObject({ agency: "iantd", specialty: "cavern" });
    expect(cavernFrom("International Association of Nitrox and Technical Divers")).toMatchObject({
      agency: "iantd",
    });
    expect(cavernFrom("International Association of Nitrox & Technical Divers")).toMatchObject({
      agency: "iantd",
    });
    expect(cavernFrom("National Speleological Society Cave Diving Section")).toMatchObject({
      agency: "nss_cds",
    });
    // The society alone is still not the section that issues the card.
    expect(cavernFrom("National Speleological Society")).toMatchObject({ agency: "other" });
  });

  it("does not read NSS-CDS out of a bare NSS or out of half its name (#2091)", () => {
    // Bare NSS is the National Speleological Society, not the section that
    // issues the card; and the two halves must arrive in order, as whole words.
    const agencyOf = (name: string) =>
      prepareContactImport(
        `full_name,certification_agency,certification_level,certification_number\nA Diver,${name},Open Water,OW-1`,
      ).rows[0]?.cert?.agency;

    expect(agencyOf("NSS")).toBe("other");
    expect(agencyOf("CDS")).toBe("other");
    expect(agencyOf("CDS NSS")).toBe("other");
    expect(agencyOf("NSS-CDSX")).toBe("other");
    // An agency that already resolved is not taken over by a later one.
    expect(agencyOf("PADI/IANTD")).toBe("padi");
  });

  it("never reads a short agency code out of the middle of a word", () => {
    // This column's header aliases include the bare "agency", and in a rival's
    // *bookings* export an "Agency" column is the travel agency or booking
    // source. Every cell below contains the three letters "gue", and a
    // substring match filed each as a GUE card — an unrecognized cell became a
    // *wrongly* recognized one, silently, because `agency_unrecognized` is
    // only raised when nothing matched at all. That is strictly worse than
    // `other`: a card labelled GUE that isn't fails the staffer's lookup in
    // GUE's own portal (20260721-manual-certification), so they either refuse a
    // certified diver at the rail or stop looking cards up — and the wrong
    // label prints on the incident-ready export handed to authorities.
    const rowFor = (agency: string) =>
      prepareContactImport(
        `full_name,certification_agency,certification_level,certification_number\nA Diver,${agency},Open Water,OW-1`,
      ).rows[0];

    const notAnAgency = [
      "Guest",
      "Guest Booking",
      "Direct Guest",
      // LIFRAS, the Belgian CMAS federation, as a European roster writes it —
      // and note it is a CMAS body, so "read it as GUE" is wrong twice over.
      "Ligue Francophone",
      "Ligue Francophone de Recherches et d'Activités Subaquatiques",
      // Not only "gue": other short codes hide inside ordinary names too.
      "Cassidy Travel", // ssi
      "Padilla Dive Center", // padi
    ];
    for (const cell of notAnAgency) {
      const row = rowFor(cell);
      expect(row.cert?.agency, cell).toBe("other");
      // Silence is the actual defect: the shop must still be *told*.
      expect(
        row.issues.some((i) => i.code === "agency_unrecognized"),
        cell,
      ).toBe(true);
    }

    // Positive control — matching whole tokens must not have narrowed the real
    // shapes a cell takes, and a genuine match still raises no issue.
    const real = rowFor("GUE");
    expect(real.cert?.agency).toBe("gue");
    expect(real.issues.some((i) => i.code === "agency_unrecognized")).toBe(false);
    expect(rowFor("GUE/DIR").cert?.agency).toBe("gue");
    expect(rowFor("PADI #4471").cert?.agency).toBe("padi");
  });

  it("imports nitrox as a verified-and-flagged card only with a card number", () => {
    const withNumber = prepareContactImport(
      "full_name,nitrox_certified,nitrox_certification_number\nA Diver,yes,NX-1",
    ).rows[0];
    expect(withNumber.nitrox).toEqual({
      agency: "other",
      identifier: "NX-1",
      sourceLabel: null,
      status: "verified",
    });
    expect(withNumber.issues.some((i) => i.code === "nitrox_imported_verified")).toBe(true);

    const flagOnly = prepareContactImport("full_name,nitrox_certified\nB Diver,yes").rows[0];
    expect(flagOnly.nitrox).toBeNull();
    // A `warning`, not a note: the source said the diver holds a nitrox card
    // and none came across, so a nitrox-required departure will hold them. It
    // sits at the same level as `level_no_card_number`, which is the same
    // failure one card kind over.
    expect(flagOnly.issues).toContainEqual({ level: "warning", code: "nitrox_no_card_number" });
  });

  /**
   * The level and specialty cards have said which of the two states they landed
   * in since they were written; the nitrox card said "imported as verified"
   * whichever it landed in. `nitroxStatus` follows the source file's own
   * verification column, so a row that column calls unverified produces a
   * `pending` card — the one `nitroxBlocker` answers `nitrox_pending` to. A
   * staffer reading the import report is the only person who can clear it, and
   * a report that says the card arrived verified is the report that stops them.
   */
  it("says which state the nitrox card landed in, the way the other cards do", () => {
    const downgraded = prepareContactImport(
      [
        "full_name,certification_status,nitrox_certified,nitrox_certification_number",
        "A Diver,not verified,yes,NX-9",
      ].join("\n"),
    ).rows[0];
    expect(downgraded.nitrox?.status).toBe("pending");
    expect(downgraded.issues.some((i) => i.code === "nitrox_imported_pending")).toBe(true);
    expect(downgraded.issues.some((i) => i.code === "nitrox_imported_verified")).toBe(false);
  });

  it("imports a specialty card from an explicit specialty column and its own number", () => {
    const csv = [
      "full_name,certification_agency,specialty,specialty_certification_number,prior_shop",
      "Deep Diver,PADI,Deep Diver,DP-11,Calypso Divers",
    ].join("\n");
    const [row] = prepareContactImport(csv).rows;
    expect(row.specialties).toEqual([
      {
        agency: "padi",
        specialty: "deep",
        identifier: "DP-11",
        sourceLabel: "Calypso Divers",
        status: "verified",
      },
    ]);
    // The card is verified on arrival, but the gate is not: say both, and say
    // what the confirm asserts rather than that it's one tap (H-20260725-two-findings-dive-domain).
    expect(row.issues.some((i) => i.code === "specialty_imported_verified")).toBe(true);
  });

  it("reads a specialty out of a certification row that names one, and files no ladder card", () => {
    // The one-row-per-certification shape a rival's cert export actually emits.
    const csv = [
      "full_name,certification_agency,certification_level,certification_number",
      "Wreck Fan,SSI,Wreck Diver,WR-3",
    ].join("\n");
    const [row] = prepareContactImport(csv).rows;
    expect(row.specialties).toEqual([
      expect.objectContaining({ specialty: "wreck", identifier: "WR-3", agency: "ssi" }),
    ]);
    expect(row.cert).toBeNull();
    // Not "isn't a level we gate on" — it *is* a card we gate on, just not a rung.
    expect(row.issues.some((i) => i.code === "level_not_gated")).toBe(false);
  });

  /**
   * **A scooter card is not a technical rating.**
   *
   * `TECHNICAL_CERT` used to match `dpv`, so a PADI Diver Propulsion Vehicle
   * card imported under a warning naming it a *technical* rating — wrong about
   * the diver's training in exactly the way that list protects Sidemount and
   * Photography from. The outcome is the same either way (DiveDay gates on
   * neither, so nothing imports), which makes this credibility rather than
   * safety: a shop owner reading "technical rating" beside their scooter card
   * concludes the software does not know diving.
   */
  it("does not call a scooter card a technical rating, and still refuses a cave one", () => {
    // The abbreviation, because that is the token the list matched — a card
    // spelling "Diver Propulsion Vehicle" out never hit it either way, which is
    // how a first version of this test passed against both behaviours.
    const scooter =
      "full_name,certification_level,certification_number\nScooter Sam,PADI DPV Diver,DPV-9";
    const [dpv] = prepareContactImport(scooter).rows;
    expect(dpv.issues.some((issue) => issue.code === "level_is_technical")).toBe(false);

    // And the judgement this upheld rather than reversed: a cave rating is an
    // overhead ticket DiveDay does not model, and it stays refused (ADR
    // 20260718-specialty-site-cert-requirements).
    const cave =
      "full_name,certification_level,certification_number\nCave Carla,NSS-CDS Full Cave,CV-2";
    const [caveRow] = prepareContactImport(cave).rows;
    expect(caveRow.issues.some((issue) => issue.code === "level_is_technical")).toBe(true);
    expect(caveRow.cert).toBeNull();
  });

  it("reads a Cavern card as the cavern specialty, never as a rung", () => {
    // Out of the technical list since cavern became a gate, so
    // nothing but the specialty path may claim it.
    const csv =
      "full_name,certification_level,certification_number\nSpring Sue,NSS-CDS Cavern Diver,CV-1";
    const [row] = prepareContactImport(csv).rows;
    expect(row.cert).toBeNull();
    expect(row.specialties).toEqual([expect.objectContaining({ specialty: "cavern" })]);
  });

  it.each(["NSS-CDS Full Cave", "GUE Cave 1", "TDI Intro to Cave", "Cave DPV"])(
    "never infers a Cavern card from the cave rating %s",
    (level) => {
      const csv = `full_name,certification_level,certification_number\nCave Carla,${level},CV-2`;
      const [row] = prepareContactImport(csv).rows;
      expect(row.cert).toBeNull();
      expect(row.specialties).toEqual([]);
      expect(row.issues.some((issue) => issue.code === "level_is_technical")).toBe(true);
    },
  );

  it("keeps a real ladder rung out of the specialty path", () => {
    const csv =
      "full_name,certification_level,certification_number\nLadder Only,Advanced Open Water,AOW-1";
    const [row] = prepareContactImport(csv).rows;
    expect(row.specialties).toEqual([]);
    expect(row.cert).toMatchObject({ level: "advanced_open_water", identifier: "AOW-1" });
  });

  it("reads 'Advanced Wreck Diver' as the wreck specialty, not the Advanced rung", () => {
    const csv =
      "full_name,certification_level,certification_number\nAmbiguous,Advanced Wreck Diver,AW-1";
    const [row] = prepareContactImport(csv).rows;
    expect(row.specialties).toEqual([expect.objectContaining({ specialty: "wreck" })]);
    expect(row.cert).toBeNull();
  });

  it("never files a specialty-named level column as a ladder card, even alongside a specialty column", () => {
    // The sharp case: "Advanced Wreck Diver" is a penetration rating, and filing
    // it as a verified Advanced Open Water card would clear that gate on the spot.
    const csv =
      "full_name,certification_level,certification_number,specialty,specialty_certification_number\nBoth,Advanced Wreck Diver,AW-2,Deep Diver,DP-2";
    const [row] = prepareContactImport(csv).rows;
    expect(row.cert).toBeNull();
    expect(row.specialties).toEqual([expect.objectContaining({ specialty: "deep" })]);
    expect(row.issues.some((i) => i.code === "level_names_specialty")).toBe(true);
  });

  it("imports every specialty a cell names, under the diver's one agency number", () => {
    // An agency number identifies the diver, not the card, so a "Deep & Wreck"
    // cell is two cards under one number — not a conflict to refuse.
    const csv = "full_name,specialty,specialty_certification_number\nTwo Cards,Deep & Wreck,ONE-1";
    const [row] = prepareContactImport(csv).rows;
    expect(row.specialties.map((c) => c.specialty).sort()).toEqual(["deep", "wreck"]);
    expect(row.specialties.every((c) => c.identifier === "ONE-1")).toBe(true);
  });

  it("uses the row's card number for a specialty column that has no number of its own", () => {
    // A PADI diver's Deep card carries the same PADI number as their level card.
    const csv =
      "full_name,certification_level,certification_number,specialty\nOne Number,Open Water,PADI-9,Deep Diver";
    const [row] = prepareContactImport(csv).rows;
    expect(row.cert).toMatchObject({ level: "open_water", identifier: "PADI-9" });
    expect(row.specialties).toEqual([
      expect.objectContaining({ specialty: "deep", identifier: "PADI-9" }),
    ]);
  });

  it("never fabricates a specialty card number", () => {
    const noNumber = prepareContactImport("full_name,specialty\nNo Number,Night Diver").rows[0];
    expect(noNumber.specialties).toEqual([]);
    expect(
      noNumber.issues.some((i) => i.level === "warning" && i.code === "specialty_no_card_number"),
    ).toBe(true);
  });

  it("declines a card number too long to key an index on, instead of failing the import", () => {
    const huge = "X".repeat(200);
    const csv = `full_name,certification_level,certification_number\nLong Number,Open Water,${huge}`;
    const [row] = prepareContactImport(csv).rows;
    expect(row.cert).toBeNull();
    expect(row.action).toBe("import");
    expect(row.issues.some((i) => i.code === "level_no_card_number")).toBe(true);
  });

  it("leaves a specialty it doesn't gate on for a human", () => {
    const csv = "full_name,specialty,specialty_certification_number\nSidemount Fan,Sidemount,SM-1";
    const [row] = prepareContactImport(csv).rows;
    expect(row.action).toBe("import");
    expect(row.specialties).toEqual([]);
    expect(row.issues.some((i) => i.code === "specialty_not_gated")).toBe(true);
  });

  it("merges a repeated email's cards onto the same diver instead of discarding them", () => {
    // The shape of a certification export: one row per card, so a three-card
    // diver appears three times. Treating rows 2-3 as duplicate people is how
    // every card after the first used to be silently dropped.
    const csv = [
      "full_name,email,certification_agency,certification_level,certification_number",
      "Multi Card,multi@example.com,PADI,Advanced Open Water,AOW-5",
      "Multi Card,multi@example.com,PADI,Deep Diver,AOW-5",
      "Multi Card,multi@example.com,PADI,Wreck Diver,AOW-5",
    ].join("\n");
    const prepared = prepareContactImport(csv);
    expect(prepared.rows.map((r) => r.action)).toEqual(["import", "merge", "merge"]);
    expect(prepared.rows[1].mergedIntoRow).toBe(1);
    // Every card survives — one ladder card and two specialty cards.
    expect(prepared.rows[0].cert).toMatchObject({ level: "advanced_open_water" });
    expect(prepared.rows[1].specialties).toEqual([expect.objectContaining({ specialty: "deep" })]);
    expect(prepared.rows[2].specialties).toEqual([expect.objectContaining({ specialty: "wreck" })]);
    expect(prepared.totals).toMatchObject({ importable: 1, merged: 2, skipped: 0, withCard: 1 });
    expect(prepared.totals.withSpecialty).toBe(2);
  });

  it("still skips a nameless row outright", () => {
    const prepared = prepareContactImport("full_name,email\n,orphan@example.com");
    expect(prepared.rows[0].action).toBe("skip");
    expect(prepared.rows[0].cert).toBeNull();
  });

  it("imports a card for staff review when the file itself says it was never verified", () => {
    const csv = [
      "full_name,certification_level,certification_number,cert_status",
      "Unverified Uma,Open Water,OW-11,unverified",
    ].join("\n");
    const [row] = prepareContactImport(csv).rows;
    // The whole verified-on-import posture rests on the prior system having
    // checked the card. Here it says it didn't.
    expect(row.cert).toMatchObject({ identifier: "OW-11", status: "pending" });
    expect(row.issues.some((i) => i.code === "card_marked_unverified")).toBe(true);
  });

  it("carries dive insurance across as the free text the file holds", () => {
    const [row] = prepareContactImport("full_name,dan_number\nInsured Diver,DAN #12345").rows;
    expect(row.diveInsurance).toBe("DAN #12345");
  });

  it("drops a malformed email so it can't mis-match a diver on dedup", () => {
    const [row] = prepareContactImport("full_name,email\nBad Row,not-an-email").rows;
    expect(row.email).toBeNull();
    expect(row.issues.some((i) => i.code === "email_invalid")).toBe(true);
  });

  it("round-trips a cell the export guarded against spreadsheet-formula injection", () => {
    // export/index.ts prefixes a leading '=' with an apostrophe; the importer strips it.
    const [row] = prepareContactImport("full_name\n'=cmd").rows;
    expect(row.fullName).toBe("=cmd");

    // Also strips for tab and carriage return (which then get trimmed as whitespace)
    const [rowTab] = prepareContactImport("full_name\n'\tcmd").rows;
    expect(rowTab.fullName).toBe("cmd");

    const [rowCr] = prepareContactImport('full_name\n"\'\rcmd"').rows;
    expect(rowCr.fullName).toBe("cmd");
  });

  it("counts cards, specialties, and nitrox only among importable rows", () => {
    const csv = [
      "full_name,email,certification_level,certification_number,specialty,specialty_certification_number,nitrox_certified,nitrox_certification_number",
      "Keep,keep@example.com,Open Water,OW-1,Deep Diver,DP-1,yes,NX-1",
      ",skip@example.com,Open Water,OW-2,Deep Diver,DP-2,yes,NX-2",
    ].join("\n");
    const prepared = prepareContactImport(csv);
    expect(prepared.totals).toMatchObject({
      importable: 1,
      withCard: 1,
      withSpecialty: 1,
      withNitrox: 1,
    });
  });

  it("trusts a truthy waiver_accepted and carries the source label and document URLs through", () => {
    const csv = [
      "full_name,waiver_accepted,waiver_signed_at,waiver_source_name,waiver_document_url,medical_document_url",
      "Wanda Waiver,yes,2025-01-15,Old Shop,https://old.example.com/w.jpg,https://old.example.com/m.jpg",
    ].join("\n");
    const [row] = prepareContactImport(csv).rows;
    expect(row.waiver).toEqual({
      signedAt: "2025-01-15",
      sourceLabel: "Old Shop",
      documentUrl: "https://old.example.com/w.jpg",
      medicalDocumentUrl: "https://old.example.com/m.jpg",
    });
    expect(row.issues.some((i) => i.code === "waiver_imported")).toBe(true);
  });

  it("leaves waiver null when waiver_accepted is absent or falsy", () => {
    expect(
      prepareContactImport("full_name,waiver_accepted\nNo Claim,no").rows[0].waiver,
    ).toBeNull();
    expect(prepareContactImport("full_name\nNo Column").rows[0].waiver).toBeNull();
  });

  it("drops an unparseable waiver_signed_at rather than misdating legal evidence", () => {
    const csv = "full_name,waiver_accepted,waiver_signed_at\nBad Date,yes,not-a-real-date";
    const [row] = prepareContactImport(csv).rows;
    expect(row.waiver).toMatchObject({ signedAt: null });
    expect(row.issues.some((i) => i.code === "waiver_date_invalid")).toBe(true);
  });

  it("rejects an impossible calendar date the same way a malformed one is rejected", () => {
    const csv = "full_name,waiver_accepted,waiver_signed_at\nFeb Bad,yes,2025-02-31";
    const [row] = prepareContactImport(csv).rows;
    expect(row.waiver?.signedAt).toBeNull();
  });

  it("counts waivers only among importable rows", () => {
    const csv = [
      "full_name,email,waiver_accepted",
      "Keep,keep@example.com,yes",
      ",skip@example.com,yes",
    ].join("\n");
    expect(prepareContactImport(csv).totals.withWaiver).toBe(1);
  });
});
