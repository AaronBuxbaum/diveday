import { describe, expect, it } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { staffTranslator } from "@/i18n/staff-messages";
import { IMPORT_SCOPE_ROW_KEYS } from "@/lib/public-site/migration-guides";
import { INTERNAL_VOCABULARY } from "@/test/copy";
import { prepareContactImport } from "@/test/import-fixture";
import { IMPORT_HONESTY_TABLE, type ImportScopeRowId } from "./import";

describe("IMPORT_HONESTY_TABLE", () => {
  // The table itself holds codes; the words live in the bundles. These
  // assertions read the published English through the diver-bundle map the
  // switching pages render from, so they still pin the copy a shop owner sees.
  const en = diverTranslator("en-US");
  const row = (id: ImportScopeRowId) => {
    const entry = IMPORT_HONESTY_TABLE.find((r) => r.id === id);
    expect(entry, `${id} row`).toBeDefined();
    return {
      scope: entry?.scope,
      what: en(IMPORT_SCOPE_ROW_KEYS[id].what),
      detail: en(IMPORT_SCOPE_ROW_KEYS[id].detail),
    };
  };

  it("uses only the two calm scope buckets — no alarm-red partial/never chips", () => {
    for (const entry of IMPORT_HONESTY_TABLE) {
      expect(["included", "stays-behind"]).toContain(entry.scope);
    }
  });

  it("has diver-bundle words for every row — no row can render as a bare key", () => {
    for (const entry of IMPORT_HONESTY_TABLE) {
      const keys = IMPORT_SCOPE_ROW_KEYS[entry.id];
      expect(en(keys.what), `${entry.id} what`).not.toBe(keys.what);
      expect(en(keys.detail), `${entry.id} detail`).not.toBe(keys.detail);
    }
  });

  it("keeps payment credentials behind while importing payment evidence separately", () => {
    const behind = IMPORT_HONESTY_TABLE.filter((entry) => entry.scope === "stays-behind").map(
      (entry) => entry.id,
    );
    expect(behind).toEqual(expect.arrayContaining(["cardOnFile"]));
    expect(row("cardOnFile").what).toBe("Credit card details");
    expect(row("cardOnFile").detail).toMatch(/never imports card numbers/i);
    expect(row("serviceHistory").what).toBe("Gear service history");

    const history = row("paymentHistory");
    expect(history.scope).toBe("included");
    expect(history.detail).toMatch(/unverified/i);
    expect(history.detail).toMatch(/never becomes a live Stripe order/i);
  });

  // The row that replaced "Booking, trip & service history" must not read as a
  // promise that a diver's dive history came across: an orders export holds
  // cancellations, and the whole safety of this feature is that a booking record
  // never gets counted as a dive (ADR 20260725-import-prior-visits).
  it("states past visits as booking records that never become trips", () => {
    const visits = row("pastVisits");
    expect(visits.what).toMatch(/^Past visits/);
    expect(visits.scope).toBe("included");
    expect(visits.detail).toMatch(/not a dive/i);
    expect(visits.detail).toMatch(/never appears on your schedule/i);
    expect(visits.detail).toMatch(/capacity/i);
  });

  it("states waiver/medical acceptance as trusted and marked imported", () => {
    const waiver = row("signedWaivers");
    expect(waiver.what).toBe("Signed waivers & medical clearance");
    expect(waiver.scope).toBe("included");
    expect(waiver.detail).toMatch(/trust/i);
    expect(waiver.detail).toMatch(/imported/i);
  });

  /**
   * **All three card rows state what always happens and leave the status to the
   * file** — the nitrox row's shape, because the fact behind them is
   * established rather than assumed.
   *
   * The fact: `prepareContactImport` resolves **one** `cardStatus` per source
   * row and hands the same value to the level card, every specialty and the
   * nitrox card ("Same answer for every card kind on the row: only the source's
   * own status can downgrade one"). So there is no path on which a level or a
   * specialty card lands verified while nitrox does not, and the two rows that
   * still said "imported verified" were carrying the exact over-claim the
   * nitrox row had just shed. Stacked, they were worse than that: nitrox being
   * the only row phrased conditionally invited a reader to infer a difference
   * in behaviour that does not exist.
   *
   * What *does* differ between them is the **gate**, and that is real, so each
   * row names its own:
   *
   *  - a level card clears the level gate the moment it lands verified —
   *    `certificationBlocker` reads `status` through `validVerifiedCertification`
   *    and has no `importedAt` term, so the one-tap confirm is a record-keeping
   *    act rather than a gate;
   *  - a specialty card does not — `specialtyBlocker` requires
   *    `verified AND (importedAt is null OR reviewedAt is not null)`, so an
   *    imported one answers `specialty_import_unconfirmed` until a staffer taps
   *    it, and a downgraded one answers `specialty_pending`. Both shut, which is
   *    why the row can say "whatever your file says" without qualifying it.
   */
  it("states the certification row as one state: imported, clearing the level gate unless the file downgrades it", () => {
    const cert = row("certificationCard");
    expect(cert.what).toBe("Certification record");
    expect(cert.scope).toBe("included");
    expect(cert.detail).toMatch(/marked imported/i);
    expect(cert.detail).toMatch(/level gate/i);
    // The condition, named — not an unqualified promise about the outcome.
    expect(cert.detail).toMatch(/unless your file says the card was never verified/i);
    expect(cert.detail).toMatch(/unrecognized levels/i);
  });

  it("never promises the imported level card lands verified — the source file can say otherwise", () => {
    // As with nitrox: "verified" survives as the file's own verdict being
    // reported, never as an outcome DiveDay is claiming.
    expect(row("certificationCard").detail).not.toMatch(/imported verified/i);
    expect(row("certificationCard").detail).not.toMatch(/imported as verified/i);

    const downgraded = prepareContactImport(
      [
        "full_name,certification_status,certification_level,certification_number",
        "A Diver,not verified,Open Water,OW-9",
      ].join("\n"),
    ).rows[0];
    expect(downgraded.cert?.status).toBe("pending");
  });

  it("states the specialty row as one state: imported, with its own gate shut until a staffer taps it", () => {
    const specialty = row("specialtyCards");
    expect(specialty.scope).toBe("included");
    expect(specialty.detail).toMatch(/marked imported/i);
    expect(specialty.detail).toMatch(/one-tap confirm/i);
    // Unconditional about the *gate*, because both statuses shut it — and
    // therefore silent about which status the card lands in.
    expect(specialty.detail).toMatch(/whatever your file says/i);
    expect(specialty.detail).not.toMatch(/as verified/i);

    const downgraded = prepareContactImport(
      [
        "full_name,certification_status,specialty,specialty_certification_number",
        "A Diver,not verified,Deep,SP-9",
      ].join("\n"),
    ).rows[0];
    expect(downgraded.specialties[0]?.status).toBe("pending");
  });

  /**
   * The nitrox row is the one line on this table a shop reads to decide what to
   * trust about gas during a migration, so every clause of it is checked here
   * against the code that decides the outcome rather than against the sentence
   * one might expect. One state rather than three, and each assertion names the
   * mechanism it stands on:
   *
   *  - "marked imported" — `importedAt` on the row `prepareContactImport`
   *    builds, and the only marker `authorizesNitroxFill` reads.
   *  - "one-tap confirm" — an imported card confirms on one tap and carries no
   *    separate card-sighting attestation (`reviewNitroxCertification`); only a
   *    still-unsighted self-declaration asks for the card in hand.
   *  - "plain air" — `authorizesNitroxFill` is `verified AND (importedAt is
   *    null OR reviewedAt is not null)`, so an imported, unconfirmed card is
   *    outside it and `setBookingNitrox` answers `certified: false`.
   *  - "boarding never waits on it" — `nitroxBlocker` (src/lib/boarding/readiness/)
   *    reads `status` and nothing else: it has no `importedAt`/`reviewedAt`
   *    term at all, which is exactly why the confirm can gate the fill without
   *    ever holding a diver off the boat.
   */
  it("states nitrox as one state: imported, the confirm gates the fill, boarding waits only on a downgrade", () => {
    const nitrox = row("nitrox");
    expect(nitrox.what).toBe("Nitrox");
    expect(nitrox.scope).toBe("included");
    expect(nitrox.detail).toMatch(/marked imported/i);
    expect(nitrox.detail).toMatch(/one-tap confirm/i);
    expect(nitrox.detail).toMatch(/plain air/i);
    // The claim as the dive-domain review left it. "Boarding never waits on it"
    // was true of the ordinary import and false of the downgrade the test below
    // this one proves, so the row names the condition instead.
    expect(nitrox.detail).toMatch(/boarding waits on it only where/i);
  });

  /**
   * And the clause it must NOT carry: "Imported as verified
   * nitrox certification". The importer does not promise
   * that: a source file whose own `certification_status` column says the card
   * was never verified downgrades every card on the row to `pending`
   * (`cardStatus` → `nitroxStatus` in prepareContactImport), and a pending
   * nitrox card *is* a boarding blocker on a nitrox-required trip
   * (`nitrox_pending`). The published sentence therefore states what always
   * happens — it arrives, marked imported — and leaves the status to the file.
   * The behaviour is pinned below this describe block; this is the copy half.
   */
  it("never promises the imported nitrox card lands verified — the source file can say otherwise", () => {
    // The promise it must not make, not the word. "Verified" survives in the
    // row as "never verified", which is the source file's own verdict being
    // reported rather than an outcome DiveDay is claiming.
    expect(row("nitrox").detail).not.toMatch(/imported as verified/i);

    const downgraded = prepareContactImport(
      [
        "full_name,certification_status,nitrox_certified,nitrox_certification_number",
        "A Diver,not verified,yes,NX-9",
      ].join("\n"),
    ).rows[0];
    expect(downgraded.nitrox?.status).toBe("pending");
  });

  /**
   * And the clause that replaced it has to survive the same check. The row read
   * "boarding never waits on it" until this test existed — true of the ordinary
   * import, false of the downgrade above. A `pending` nitrox card is what
   * `nitroxBlocker` answers `nitrox_pending` to, and that is a boarding blocker
   * on a nitrox-required departure (both branches pinned in
   * `readiness.test.ts`). An unqualified promise about boarding is the one
   * sentence on this table a shop would plan a migration around, so the row
   * names the condition instead, on both surfaces that render it.
   */
  it("qualifies the boarding claim, because a downgraded nitrox card does block", () => {
    for (const detail of [
      row("nitrox").detail,
      staffTranslator("en-US")("settings.import.scopeTable.nitrox.detail"),
    ]) {
      expect(detail).not.toMatch(/never waits/i);
      expect(detail).toMatch(/only where/i);
    }
  });

  /**
   * One table, two surfaces. The switching guides render it through
   * `IMPORT_SCOPE_ROW_KEYS` and the staff importer through its own staff-bundle
   * map (the one-bundle-per-surface rule), and the nitrox row is the same
   * sentence in both because it is the same claim about the same importer —
   * the shape docs/product/marketing.md records for the export's credentials
   * wording: change both surfaces together or neither.
   */
  it("says the same thing on the staff importer as on the switching guides", () => {
    const staff = staffTranslator("en-US");
    expect(staff("settings.import.scopeTable.nitrox.detail")).toBe(row("nitrox").detail);
  });

  it("says waiver/medical documents accept both images and PDFs", () => {
    const docs = row("waiverDocuments");
    expect(docs.what).toBe("Waiver / medical documents");
    expect(docs.detail).toMatch(/pdf/i);
  });

  it("brings specialty cards across, and says the dive waits on the staff confirm", () => {
    const specialty = row("specialtyCards");
    expect(specialty.what).toMatch(/^Specialty certifications/);
    expect(specialty.scope).toBe("included");
    // **No longer `/verified/`, and that is the point**. This
    // asserted the row promised the card arrives verified, which the importer
    // does not promise: one `cardStatus` serves every card kind on a row, and a
    // source file's own status column downgrades all of them together. The
    // block below pins what replaced it — what always happens, with the status
    // left to the file.
    //
    // The gate rule is the whole reason this row can be honest — it must be
    // stated on the row itself, not buried in a page's surrounding prose.
    expect(specialty.detail).toMatch(/confirm/i);
  });

  it("brings dive insurance across without implying it is a gate", () => {
    const insurance = row("diveInsurance");
    expect(insurance.what).toBe("Dive insurance (DAN)");
    expect(insurance.scope).toBe("included");
    expect(insurance.detail).toMatch(/never a gate/i);
  });

  it("brings internal & diver notes across into diver profiles", () => {
    const notes = row("diverNotes");
    expect(notes.what).toBe("Diver & staff notes");
    expect(notes.scope).toBe("included");
    expect(notes.detail).toMatch(/notes/i);
  });

  it("never leaks internal vocabulary into a table three surfaces render verbatim", () => {
    // This table is rendered on both switching pages and in the import wizard.
    // An ADR id or a decision-register id here reaches a shop owner as a dead
    // end — say the thing the reference points at instead.
    for (const entry of IMPORT_HONESTY_TABLE) {
      const resolved = row(entry.id);
      expect(resolved.what, `${entry.id} — what`).not.toMatch(INTERNAL_VOCABULARY);
      expect(resolved.detail, `${entry.id} — detail`).not.toMatch(INTERNAL_VOCABULARY);
    }
  });

  it("parses internal notes from internal_notes, comments, and notes columns", () => {
    const csv = `name,email,notes\nSam Diver,sam@example.com,"Needs size L BCD, prefers morning dives"`;
    const prepared = prepareContactImport(csv);
    expect(prepared.fatal).toBeNull();
    expect(prepared.rows[0].notes).toBe("Needs size L BCD, prefers morning dives");
    expect(prepared.totals.withNotes).toBe(1);
  });
});
