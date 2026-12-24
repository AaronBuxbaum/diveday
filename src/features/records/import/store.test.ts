import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { recordRentalFit } from "@/db/gear/rental-fit";
import {
  cards,
  internalNotes,
  peopleWithRemoved,
  personRoles,
  rentalFitProfiles,
  shops,
  userAccounts,
  waiverRecords,
  waiverTemplates,
} from "@/db/schema/index";
import { rentalFitSizeText as fitSize } from "@/lib/gear/rental-fit-text";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";
import { guardianSignatureMissing, signingDate } from "@/lib/people/guardian";
import { nowDate } from "@/lib/time/clock";
import { isCompletedWaiverCurrent } from "@/lib/waivers/waivers";
import { fileScopedShopContext } from "@/test/db";
import { prepareContactImport } from "@/test/import-fixture";
import { instance } from "@/test/narrow";
import { insertCard, insertPerson, insertShop, insertWaiverRecord } from "@/test/rows";
import { commitContactImport } from "@/test/words-wiring";
import { accountPersonId, personByEmail } from "./store.test-support";

// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("commitContactImport", () => {
  it("creates divers with a diver role, a verified-and-flagged imported card, and a rental fit", async () => {
    const { db, shop } = ctx;
    const csv = [
      "full_name,email,phone,certification_agency,certification_level,certification_number,prior_shop,wetsuit_size,fin_size",
      "Nadia Okonkwo,nadia.import@example.com,+1 305 555 0140,PADI,Advanced Open Water,AOW-778,Blue Horizon Divers,3mm/M,L",
    ].join("\n");
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary).toMatchObject({ peopleCreated: 1, peopleUpdated: 0, cardsAdded: 1 });

    const person = await personByEmail(db, shop.id, "nadia.import@example.com");
    // E.164, not the spacing the CSV carried: every writer of `people.phone`
    // normalises so the column does not change meaning when a shop edits its
    // address (src/db/people/person-phone.ts).
    expect(person).toMatchObject({ fullName: "Nadia Okonkwo", phone: "+13055550140" });
    if (!person) throw new Error("person not created");

    const roles = await db
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(eq(personRoles.personId, person.id));
    expect(roles.map((r) => r.role)).toEqual(["diver"]);

    const [card] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, person.id)));
    // Imported cards land verified (the prior system checked them), flagged
    // imported with the prior-shop label, and reviewedAt null so the diver UI
    // surfaces a one-tap confirm. This is the line (ADR 20260724-import-verified-cards).
    expect(card).toMatchObject({
      level: "advanced_open_water",
      agency: "padi",
      status: "verified",
      importedFromLabel: "Blue Horizon Divers",
      reviewedAt: null,
    });
    expect(card.importedAt).toBeInstanceOf(Date);

    const [profile] = await db
      .select()
      .from(rentalFitProfiles)
      .where(eq(rentalFitProfiles.personId, person.id));
    expect(profile).toMatchObject({ wetsuitSize: "3mm/M", finSize: "L" });
  });

  it("matches an existing diver by email — updating, not duplicating — and leaves a card on file alone", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const first = "full_name,email,phone\nRepeat Rita,rita.import@example.com,111";
    await commitContactImport(db, shop.id, prepareContactImport(first), importer);

    const second = [
      "full_name,email,phone,certification_agency,certification_level,certification_number",
      "Repeat Rita,RITA.IMPORT@example.com,222,SSI,Open Water,OW-555",
    ].join("\n");
    const summary = await commitContactImport(db, shop.id, prepareContactImport(second), importer);
    expect(summary).toMatchObject({ peopleCreated: 0, peopleUpdated: 1, cardsAdded: 1 });

    // One person, phone updated in place.
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shop.id),
          eq(peopleWithRemoved.email, "rita.import@example.com"),
        ),
      );
    expect(person).toMatchObject({ phone: "222" });

    // Re-importing the same card number does not touch it a second time.
    const again = await commitContactImport(db, shop.id, prepareContactImport(second), importer);
    expect(again).toMatchObject({ cardsAdded: 0, cardsSkippedExisting: 1, peopleUpdated: 1 });
  });

  it("normalizes the phone on the update branch too, not only on insert", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    await commitContactImport(
      db,
      shop.id,
      prepareContactImport("full_name,email\nUpdate Ursula,ursula.import@example.com"),
      importer,
    );
    await commitContactImport(
      db,
      shop.id,
      prepareContactImport(
        "full_name,email,phone\nUpdate Ursula,ursula.import@example.com,305-555-0143",
      ),
      importer,
    );

    const person = await personByEmail(db, shop.id, "ursula.import@example.com");
    expect(person).toMatchObject({ phone: "+13055550143" });
  });

  it("merges rental sizes without wiping ones the import doesn't carry", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    await commitContactImport(
      db,
      shop.id,
      prepareContactImport(
        "full_name,email,wetsuit_size,fin_size\nSize Sam,sam.import@example.com,3mm/M,L",
      ),
      importer,
    );
    // A second file carrying only a BCD size must not erase the wetsuit/fin on file.
    await commitContactImport(
      db,
      shop.id,
      prepareContactImport("full_name,email,bcd_size\nSize Sam,sam.import@example.com,M"),
      importer,
    );

    const person = await personByEmail(db, shop.id, "sam.import@example.com");
    if (!person) throw new Error("person not created");
    const [profile] = await db
      .select()
      .from(rentalFitProfiles)
      .where(eq(rentalFitProfiles.personId, person.id));
    expect(profile).toMatchObject({ bcdSize: "M", wetsuitSize: "3mm/M", finSize: "L" });
    // **And claims nothing.** Five of the eleven `rents_*` columns are `not
    // null default true`, so a row created by the importer with no flags at
    // all stated a fit claiming six pieces nobody ticked. A size says what
    // fits, never what the diver asked for.
    expect(profile).toMatchObject({
      rentsBcd: false,
      rentsRegulator: false,
      rentsWetsuit: false,
      rentsMask: false,
      rentsFins: false,
      rentsWeights: false,
      rentsDiveComputer: false,
    });
  });

  it("never rewrites what a diver already said they rent (issue #1754)", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    await commitContactImport(
      db,
      shop.id,
      prepareContactImport("full_name,email\nStated Steph,steph.import@example.com"),
      importer,
    );
    const person = await personByEmail(db, shop.id, "steph.import@example.com");
    if (!person) throw new Error("person not created");
    // The diver's own answer, given on their gear form.
    await recordRentalFit(db, {
      shopId: shop.id,
      personId: person.id,
      rentsWetsuit: true,
      rentsMask: false,
      rentsFins: true,
      wetsuitSize: fitSize.parse("3mm/M"),
    });

    // A later file carrying a size must merge with that, not flatten it: the
    // all-false baseline is for a profile the import *creates*, and `set:`
    // carries only sizes for exactly this reason.
    await commitContactImport(
      db,
      shop.id,
      prepareContactImport("full_name,email,bcd_size\nStated Steph,steph.import@example.com,M"),
      importer,
    );

    const [profile] = await db
      .select()
      .from(rentalFitProfiles)
      .where(eq(rentalFitProfiles.personId, person.id));
    expect(profile).toMatchObject({
      rentsWetsuit: true,
      rentsMask: false,
      rentsFins: true,
      wetsuitSize: "3mm/M",
      bcdSize: "M",
    });
  });

  it("never lands a size the diver's own fit form could not save back (issue #1754)", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    // A staffer's note filed under "wetsuit size" in the prior system, 45
    // characters. Stored whole, it failed `safeParse` on both writers of
    // `rental_fit_profiles` — the staff fit editor and the `/ready` gear form —
    // so every visible box read right and the save died. `boot_size` is the quietest of the four: no form has a box of its
    // own for it.
    const wetsuitCell = "Medium Large, long torso, prefers 5mm not 3mm";
    const bootCell = "Wide, 9.5 US in a 10 EU boot, sock liner too";
    expect(wetsuitCell.length).toBeGreaterThan(RENTAL_FIT_TEXT_LIMITS.size);
    expect(bootCell.length).toBeGreaterThan(RENTAL_FIT_TEXT_LIMITS.size);
    const csv = [
      "full_name,email,wetsuit_size,boot_size,fin_size",
      `Overlong Olive,olive.import@example.com,"${wetsuitCell}","${bootCell}",L`,
    ].join("\n");
    await commitContactImport(db, shop.id, prepareContactImport(csv), importer);

    const person = await personByEmail(db, shop.id, "olive.import@example.com");
    if (!person) throw new Error("person not created");
    const [profile] = await db
      .select()
      .from(rentalFitProfiles)
      .where(eq(rentalFitProfiles.personId, person.id));

    // The predicate every fit form applies, run against what actually landed:
    // a stored size must survive being posted straight back.
    const resubmittable = z.string().trim().max(RENTAL_FIT_TEXT_LIMITS.size);
    for (const size of [
      profile?.bcdSize,
      profile?.wetsuitSize,
      profile?.drysuitSize,
      profile?.bootSize,
      profile?.finSize,
    ]) {
      if (size !== null && size !== undefined) {
        expect(resubmittable.safeParse(size).success).toBe(true);
      }
    }
    // Declined rather than truncated: a cut-off size is a plausible-looking
    // wrong size on the packing list, while an absent one is a gap
    // `rentalFitCompleteness` chases and the diver's gear form asks for again.
    // The readable size on the same row still lands, so one unusable cell
    // never costs the diver the sizes their old shop did record.
    expect(profile?.wetsuitSize).toBeNull();
    // An unusable boot size stays absent; the independent fin size survives.
    expect(profile?.bootSize).toBeNull();
    expect(profile?.finSize).toBe("L");
  });

  it("imports a nitrox card as verified-and-flagged, surfaced for a confirm", async () => {
    const { db, shop } = ctx;
    const csv = [
      "full_name,email,nitrox_certified,nitrox_certification_number",
      "Enzo Nitrox,enzo.import@example.com,yes,NX-9001",
    ].join("\n");
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary.nitroxAdded).toBe(1);

    const person = await personByEmail(db, shop.id, "enzo.import@example.com");
    if (!person) throw new Error("person not created");
    const [card] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
    // Verified on import (fills are re-checked at fill time), flagged imported,
    // reviewedAt null so it surfaces the one-tap confirm.
    expect(card).toMatchObject({ identifier: "NX-9001", status: "verified", reviewedAt: null });
    expect(card.importedAt).toBeInstanceOf(Date);
  });

  it("imports a specialty card verified-and-flagged, with its gate held for a confirm", async () => {
    const { db, shop } = ctx;
    const csv = [
      "full_name,email,certification_agency,specialty,specialty_certification_number,prior_shop",
      "Dana Deep,dana.import@example.com,PADI,Deep Diver,DP-4242,Blue Horizon Divers",
    ].join("\n");
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary.specialtyAdded).toBe(1);

    const person = await personByEmail(db, shop.id, "dana.import@example.com");
    if (!person) throw new Error("person not created");
    const [card] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "specialty"), eq(cards.personId, person.id)));
    // Verified because the prior system checked it, flagged imported, and
    // reviewedAt null — which is exactly what `specialtyBlocker` holds the deep
    // gate on until a staffer taps confirm (ADR 20260725-import-specialty-cards).
    expect(card).toMatchObject({
      specialty: "deep",
      agency: "padi",
      identifier: "DP-4242",
      status: "verified",
      importedFromLabel: "Blue Horizon Divers",
      reviewedAt: null,
    });
    expect(card.importedAt).toBeInstanceOf(Date);

    // The same card on a second run is left alone, on this same diver.
    const again = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(again).toMatchObject({ specialtyAdded: 0, specialtySkippedExisting: 1 });
    expect(again.cardsHeldByAnotherDiver).toBe(0);
  });

  it("gives one diver every specialty their agency number carries", async () => {
    // A PADI number identifies the diver, so Deep and Wreck share it. Before the
    // table was keyed on the specialty, the second card was silently dropped.
    const { db, shop } = ctx;
    const csv = [
      "full_name,email,certification_agency,specialty,specialty_certification_number",
      "Multi Molly,molly.import@example.com,PADI,Deep & Wreck,PADI-5150",
    ].join("\n");
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary.specialtyAdded).toBe(2);

    const person = await personByEmail(db, shop.id, "molly.import@example.com");
    if (!person) throw new Error("person not created");
    const cardRows = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "specialty"), eq(cards.personId, person.id)));
    expect(cardRows.map((c) => c.specialty).sort()).toEqual(["deep", "wreck"]);
    expect(cardRows.every((c) => c.identifier === "PADI-5150")).toBe(true);
  });

  it("brings in every card of a one-row-per-card certification file", async () => {
    // The file the switching guides tell a shop to export: one row per card, so
    // the same diver's email repeats. Those rows must add cards, not be
    // discarded as duplicate people (`dive-domain-expert` review).
    const { db, shop } = ctx;
    const csv = [
      "full_name,email,certification_agency,certification_level,certification_number",
      "Cert Cass,cass.import@example.com,PADI,Advanced Open Water,PADI-777",
      "Cert Cass,cass.import@example.com,PADI,Deep Diver,PADI-777",
      "Cert Cass,cass.import@example.com,PADI,Night Diver,PADI-777",
    ].join("\n");
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary).toMatchObject({
      peopleCreated: 1,
      rowsMerged: 2,
      cardsAdded: 1,
      specialtyAdded: 2,
      rowsSkipped: 0,
    });

    // One diver, three cards, no duplicate person.
    const person = await personByEmail(db, shop.id, "cass.import@example.com");
    if (!person) throw new Error("person not created");
    const specialties = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "specialty"), eq(cards.personId, person.id)));
    expect(specialties.map((c) => c.specialty).sort()).toEqual(["deep", "night"]);
    const levels = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, person.id)));
    expect(levels).toHaveLength(1);
  });

  it("reports a card number held by a different diver as exactly that, and writes nothing", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    await commitContactImport(
      db,
      shop.id,
      prepareContactImport(
        "full_name,email,certification_level,certification_number\nFirst Holder,first.import@example.com,Open Water,SHARED-1",
      ),
      importer,
    );
    // A second diver carrying the same number: the unique index forbids the
    // card, and calling that "already on file" would tell the owner this diver
    // is carded when they are not (`security-reviewer` finding).
    const summary = await commitContactImport(
      db,
      shop.id,
      prepareContactImport(
        "full_name,email,certification_level,certification_number\nSecond Holder,second.import@example.com,Open Water,SHARED-1",
      ),
      importer,
    );
    expect(summary).toMatchObject({
      peopleCreated: 1,
      cardsAdded: 0,
      cardsSkippedExisting: 0,
      cardsHeldByAnotherDiver: 1,
    });
    const second = await personByEmail(db, shop.id, "second.import@example.com");
    if (!second) throw new Error("second person not created");
    expect(
      await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "level"), eq(cards.personId, second.id))),
    ).toHaveLength(0);
  });

  it("never sees another shop's divers or card numbers", async () => {
    const { db, shop } = ctx;
    const rival = await insertShop(db, {
      name: "Rival Reef",
      slug: "rival-reef-import",
      timezone: "America/New_York",
    });
    const rivalDiver = await insertPerson(db, rival.id, {
      fullName: "Rival Rae",
      email: "shared.import@example.com",
    });
    await insertCard(
      db,
      { shopId: rival.id, personId: rivalDiver.id },
      {
        reviewedAt: nowDate(),
        reviewedByPersonId: rivalDiver.id,
        kind: "specialty",
        agency: "padi",
        specialty: "deep",
        identifier: "RIVAL-1",
        status: "verified",
      },
    );

    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const summary = await commitContactImport(
      db,
      shop.id,
      prepareContactImport(
        "full_name,email,certification_agency,specialty,specialty_certification_number\nShared Email,shared.import@example.com,PADI,Deep Diver,RIVAL-1",
      ),
      importer,
    );
    // The rival's identical email did not match, and its identical card number
    // did not block: both are scoped to their own shop.
    expect(summary).toMatchObject({ peopleCreated: 1, specialtyAdded: 1 });
    const ours = await personByEmail(db, shop.id, "shared.import@example.com");
    expect(ours?.id).not.toBe(rivalDiver.id);
    const rivalCards = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "specialty"), eq(cards.personId, rivalDiver.id)));
    expect(rivalCards).toHaveLength(1);
  });

  it("imports a card pending when the file says the prior system never verified it", async () => {
    const { db, shop } = ctx;
    const csv = [
      "full_name,email,certification_level,certification_number,cert_status",
      "Unverified Uma,uma.import@example.com,Open Water,OW-4004,unverified",
    ].join("\n");
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    const person = await personByEmail(db, shop.id, "uma.import@example.com");
    if (!person) throw new Error("person not created");
    const [card] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, person.id)));
    // Pending, but still flagged imported: provenance is a fact either way.
    expect(card).toMatchObject({ status: "pending", identifier: "OW-4004" });
    expect(card.importedAt).toBeInstanceOf(Date);
  });

  it("writes nothing for skipped rows and reports the count", async () => {
    const { db, shop } = ctx;
    const csv = [
      "full_name,email",
      ",nameless.import@example.com",
      "Real Person,real.import@example.com",
    ].join("\n");
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary).toMatchObject({ peopleCreated: 1, rowsSkipped: 1 });
    expect(await personByEmail(db, shop.id, "nameless.import@example.com")).toBeNull();
  });
});

describe("commitContactImport — imported waiver acceptance (ADR 20260724-import-waiver-acceptance)", () => {
  it("trusts a row's accepted waiver, marks it imported, and stamps the actual acceptance date", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const csv = [
      "full_name,email,waiver_accepted,waiver_signed_at,waiver_source_name",
      "Ines Import,ines.import@example.com,yes,2025-03-01,Old Blue Reef Divers",
    ].join("\n");
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary).toMatchObject({ waiversAdded: 1, waiversSkippedExisting: 0 });

    const person = await personByEmail(db, shop.id, "ines.import@example.com");
    if (!person) throw new Error("person not created");
    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.personId, person.id));
    expect(record).toMatchObject({
      bookingId: null,
      status: "completed",
      signatureMethod: "imported",
      signedName: "Ines Import",
      recordedByPersonId: importer,
      medicalReviewRequired: false,
      medicalAnswers: null,
      importedFromLabel: "Old Blue Reef Divers",
    });
    expect(record?.signedAt?.toISOString().slice(0, 10)).toBe("2025-03-01");

    // A year-old import correctly reads as current the day after acceptance,
    // and correctly reads as stale once the 365-day validity window passes —
    // real dates, not the import date, drive the clock.
    if (!record) throw new Error("record not created");
    expect(isCompletedWaiverCurrent(record, 1, new Date("2025-03-02T00:00:00Z"))).toBe(true);
    expect(isCompletedWaiverCurrent(record, 1, new Date("2026-04-01T00:00:00Z"))).toBe(false);
    // Never signed against any version of this shop's own template — the
    // version check is exempt for an imported record precisely so it isn't
    // wrongly read as stale for that reason alone.
    expect(isCompletedWaiverCurrent(record, 999, new Date("2025-03-02T00:00:00Z"))).toBe(true);
  });

  it("lands the paper's date on that day west of UTC: an 18th-birthday release needs no guardian, the day before still does", async () => {
    const { db, shop } = ctx;
    const timezone = "America/New_York";
    await db.update(shops).set({ timezone }).where(eq(shops.id, shop.id));
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const csv = [
      "full_name,email,date_of_birth,waiver_accepted,waiver_signed_at",
      "Birthday Bea,bea.import@example.com,2007-06-15,yes,2025-06-15",
      "Eve Before,eve.import@example.com,2007-06-15,yes,2025-06-14",
    ].join("\n");
    await commitContactImport(db, shop.id, prepareContactImport(csv), importer);

    const signedRecord = async (email: string) => {
      const person = await personByEmail(db, shop.id, email);
      if (!person) throw new Error(`${email} not created`);
      const [record] = await db
        .select()
        .from(waiverRecords)
        .where(eq(waiverRecords.personId, person.id));
      if (!record?.signedAt) throw new Error(`${email} has no signed record`);
      return record;
    };
    const signer = { dateOfBirth: "2007-06-15", timezone, minorDeclared: false };

    const onBirthday = await signedRecord("bea.import@example.com");
    expect(signingDate(instance(onBirthday.signedAt, Date), timezone)).toBe("2025-06-15");
    expect(guardianSignatureMissing(onBirthday, signer)).toBe(false);

    const signedAtSeventeen = await signedRecord("eve.import@example.com");
    expect(signingDate(instance(signedAtSeventeen.signedAt, Date), timezone)).toBe("2025-06-14");
    expect(guardianSignatureMissing(signedAtSeventeen, signer)).toBe(true);
  });

  it("falls back to the import date when the row gives no parseable acceptance date", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const csv = [
      "full_name,email,waiver_accepted,waiver_signed_at",
      "No Date Dana,dana.import@example.com,yes,not-a-date",
    ].join("\n");
    const prepared = prepareContactImport(csv);
    expect(prepared.rows[0]?.issues.some((i) => i.code === "waiver_date_invalid")).toBe(true);
    await commitContactImport(db, shop.id, prepared, importer);
    const person = await personByEmail(db, shop.id, "dana.import@example.com");
    if (!person) throw new Error("person not created");
    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.personId, person.id));
    expect(record?.signedAt).not.toBeNull();
  });

  it("never disturbs a diver who already has current signed evidence on file", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    // No waiver_signed_at: the commit stamps import time, which is always
    // current — the point of this test is the dedup, not the date math.
    const csv = ["full_name,email,waiver_accepted", "Twice Tina,tina.import@example.com,yes"].join(
      "\n",
    );
    const prepared = prepareContactImport(csv);
    const first = await commitContactImport(db, shop.id, prepared, importer);
    expect(first.waiversAdded).toBe(1);

    // Re-importing the same file must not create a second record.
    const second = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(second).toMatchObject({ waiversAdded: 0, waiversSkippedExisting: 1 });

    const person = await personByEmail(db, shop.id, "tina.import@example.com");
    if (!person) throw new Error("person not created");
    const records = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.personId, person.id));
    expect(records).toHaveLength(1);
  });

  it("fills the gap when the diver's only existing evidence is stale, rather than trusting a mere row's existence", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const staleCsv = [
      "full_name,email,waiver_accepted,waiver_signed_at",
      "Stale Stan,stan.import@example.com,yes,2020-01-01",
    ].join("\n");
    const first = await commitContactImport(db, shop.id, prepareContactImport(staleCsv), importer);
    expect(first.waiversAdded).toBe(1);

    // A second, genuinely fresher claim must not be dropped just because a
    // (now stale, non-current) record already exists — the diver still needs
    // a fresh signature per the shop's own currency rule, and this row
    // supplies one.
    const freshCsv = [
      "full_name,email,waiver_accepted,waiver_signed_at",
      "Stale Stan,stan.import@example.com,yes,2026-06-01",
    ].join("\n");
    const second = await commitContactImport(db, shop.id, prepareContactImport(freshCsv), importer);
    expect(second).toMatchObject({ waiversAdded: 1, waiversSkippedExisting: 0 });

    const person = await personByEmail(db, shop.id, "stan.import@example.com");
    if (!person) throw new Error("person not created");
    const records = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.personId, person.id));
    expect(records).toHaveLength(2);
  });

  it("never lets an import override a live medical-review hold, however the row is dated", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    // Seed a real diver with a live, unresolved medical_review hold, the way
    // the diver-facing waiver flow creates one — never faked as an import.
    const csv = "full_name,email\nHeld Hana,hana.import@example.com";
    await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    const person = await personByEmail(db, shop.id, "hana.import@example.com");
    if (!person) throw new Error("person not created");
    const [template] = await db
      .select()
      .from(waiverTemplates)
      .where(eq(waiverTemplates.shopId, shop.id));
    if (!template) throw new Error("no template");
    await insertWaiverRecord(db, {
      shopId: shop.id,
      bookingId: null,
      personId: person.id,
      templateId: template.id,
      templateTitle: template.title,
      templateVersion: template.version,
      templateBody: template.body,
      status: "medical_review",
      signedName: "Held Hana",
      signatureMethod: "typed_consent",
      consentedAt: nowDate(),
      signedAt: nowDate(),
      medicalReviewRequired: true,
      completedAt: nowDate(),
    });

    // A row claiming acceptance, dated *after* the hold, must still be
    // refused — a live referral block is never something an import can
    // silently out-date.
    const importCsv = [
      "full_name,email,waiver_accepted,waiver_signed_at",
      "Held Hana,hana.import@example.com,yes,2026-07-01",
    ].join("\n");
    const summary = await commitContactImport(
      db,
      shop.id,
      prepareContactImport(importCsv),
      importer,
    );
    expect(summary).toMatchObject({ waiversAdded: 0, waiversSkippedMedicalHold: 1 });

    const records = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.personId, person.id));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: "medical_review" });
  });

  it("skips a waiver claim (without failing the whole row) when the shop has no waiver template", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    await db
      .update(waiverTemplates)
      .set({ deletedAt: nowDate() })
      .where(eq(waiverTemplates.shopId, shop.id));

    const csv = [
      "full_name,email,waiver_accepted",
      "No Template Nia,nia.import@example.com,yes",
    ].join("\n");
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary).toMatchObject({
      peopleCreated: 1,
      waiversAdded: 0,
      waiversSkippedNoTemplate: 1,
    });
    const person = await personByEmail(db, shop.id, "nia.import@example.com");
    expect(person).not.toBeNull();
  });

  it("drops a waiver document link that resolves to a blocked/private address, without failing the import", async () => {
    const { db, shop } = ctx;
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const csv = [
      "full_name,email,waiver_accepted,waiver_document_url",
      "Blocked Bo,bo.import@example.com,yes,http://127.0.0.1/waiver.jpg",
    ].join("\n");
    const summary = await commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    expect(summary).toMatchObject({ waiversAdded: 1, waiverDocumentsFailed: 1 });

    const person = await personByEmail(db, shop.id, "bo.import@example.com");
    if (!person) throw new Error("person not created");
    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.personId, person.id));
    expect(record?.importSourceDocumentUrl).toBeNull();
  });
});

describe("import privilege re-check (database, not JWT)", () => {
  it("passes a current owner, refuses a captain, a disabled account, and a bad shop", async () => {
    const { db, shop } = ctx;
    const owner = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    expect(await canPerson(db, shop.id, owner, "importShopData")).toBe(true);

    const captain = await accountPersonId(db, DEV_STAFF_LOGINS.captain.email);
    expect(await canPerson(db, shop.id, captain, "importShopData")).toBe(false);

    expect(
      await canPerson(db, "00000000-0000-0000-0000-000000000000", owner, "importShopData"),
    ).toBe(false);

    await db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, owner));
    expect(await canPerson(db, shop.id, owner, "importShopData")).toBe(false);
  });
});

/**
 * **A declined size survives the confirm**.
 *
 * The original cell reached the pre-commit preview and nothing else. A shop
 * importing four hundred rows will not catch twelve warnings there, and once
 * they tapped through DiveDay held nothing: "Medium Large, long torso, prefers
 * 5mm not 3mm" was gone, and the only record the shop ever knew it was a
 * spreadsheet on somebody's laptop. That is the weak half of an otherwise
 * correct decision — declining rather than truncating is right, and its whole
 * argument rested on a report that does not last.
 */
describe("commitContactImport — a declined size is kept as a staff note (issue #1801)", () => {
  const noteFiledAsASize = "Medium Large, long torso, prefers 5mm not 3mm";

  async function importOne(db: AppDb, shopId: string, csv: string) {
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    return commitContactImport(db, shopId, prepareContactImport(csv), importer);
  }

  it("files the value on the diver, and counts it", async () => {
    const { db, shop } = ctx;
    expect(noteFiledAsASize.length).toBeGreaterThan(RENTAL_FIT_TEXT_LIMITS.size);
    const summary = await importOne(
      db,
      shop.id,
      [
        "full_name,email,wetsuit_size",
        `Kept Kira,kira.import@example.com,"${noteFiledAsASize}"`,
      ].join("\n"),
    );

    expect(summary.sizesDeclined).toBe(1);

    const person = await personByEmail(db, shop.id, "kira.import@example.com");
    if (!person) throw new Error("person not created");
    const notes = await db
      .select({ body: internalNotes.body })
      .from(internalNotes)
      .where(eq(internalNotes.personId, person.id));
    // The value itself, and the piece it was about — a staffer meeting this at
    // the counter can set the size by hand without the file.
    expect(notes).toHaveLength(1);
    expect(notes[0]?.body).toContain(noteFiledAsASize);
    expect(notes[0]?.body).toContain("Wetsuit");
  });

  /**
   * **Not the rental fit's own note column.** That one holds the diver's own
   * words to the crew, diver-visible and diver-editable on their gear form, so
   * a prior shop's staff shorthand there is words put in the diver's mouth that
   * the diver can then delete.
   */
  it("leaves the diver's own note untouched", async () => {
    const { db, shop } = ctx;
    await importOne(
      db,
      shop.id,
      [
        "full_name,email,wetsuit_size",
        `Kept Kira,kira.import@example.com,"${noteFiledAsASize}"`,
      ].join("\n"),
    );

    const person = await personByEmail(db, shop.id, "kira.import@example.com");
    if (!person) throw new Error("person not created");
    const [profile] = await db
      .select()
      .from(rentalFitProfiles)
      .where(eq(rentalFitProfiles.personId, person.id));
    expect(profile?.note ?? null).toBeNull();
    // And the column it could not hold is still empty rather than truncated.
    expect(profile?.wetsuitSize ?? null).toBeNull();
  });

  it("does not stack a second copy when the same file is re-run", async () => {
    const { db, shop } = ctx;
    const csv = [
      "full_name,email,wetsuit_size",
      `Kept Kira,kira.import@example.com,"${noteFiledAsASize}"`,
    ].join("\n");
    await importOne(db, shop.id, csv);
    const second = await importOne(db, shop.id, csv);

    expect(second.sizesDeclined).toBe(0);
    const person = await personByEmail(db, shop.id, "kira.import@example.com");
    if (!person) throw new Error("person not created");
    const notes = await db
      .select({ body: internalNotes.body })
      .from(internalNotes)
      .where(eq(internalNotes.personId, person.id));
    expect(notes).toHaveLength(1);
  });
});
