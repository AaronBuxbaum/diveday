import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getTripManifest } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import * as operations from "@/db/platform/operations";
import {
  activityEvents,
  bookings,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  userAccounts,
  waiverRecords,
} from "@/db/schema";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { recordWaiverTemplate } from "@/db/waivers/waivers-templates";
import type { Role } from "@/lib/accounts/authz";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import { insertPerson, insertUserAccount, insertWaiverRecord } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  clearAnswers,
  now,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import {
  emergencyReadMedicalAlert,
  medicalAlertForSeat,
  medicalAlertPrefill,
  medicalAlertsForOfflineSave,
  medicalAlertsForTrip,
  readMedicalAlertsForPrint,
  recordMedicalAlertsPrint,
} from "./medical-alerts";

// One seeded database for the file and a rolled-back transaction per test.
const fileCtx = fileScopedShopContext();
const waiverContext = waiverContextFor(fileCtx);

const alert = "Bee-sting allergy. EpiPen in the blue dry bag.";
let seq = 0;

/** The demo seat, signed with `medicalAlert`. */
async function signedWith(medicalAlert: string) {
  const context = await waiverContext();
  const { db, shop, booking, person } = context;
  const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id, now });
  if (!issued.ok) throw new Error("expected a waiver link");
  const signed = await completeWaiver(db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: clearAnswers,
    medicalAlert,
    now,
  });
  if (!signed.ok) throw new Error(`expected a signature, got ${signed.reason}`);
  return context;
}

describe("the medical alert on the boat (issue #2960)", () => {
  it("flags the seat on the manifest, the fact only, and no other seat", async () => {
    const { db, shop, trip, booking } = await signedWith(alert);
    const manifest = await getTripManifest(db, shop.id, trip.id);
    if (!manifest) throw new Error("manifest missing");
    const row = manifest.divers.find((diver) => diver.bookingId === booking.id);
    expect(row?.medicalAlert).toBe(true);
    // The manifest every staffer opens never carries the words.
    expect(JSON.stringify(manifest)).not.toContain("EpiPen");
    for (const other of manifest.divers.filter((diver) => diver.bookingId !== booking.id)) {
      expect(other.medicalAlert, other.fullName).not.toBe(true);
    }
  });

  it("changes no count, readiness or roll-call fact on the manifest", async () => {
    const withAlert = await signedWith(alert);
    const flagged = await getTripManifest(withAlert.db, withAlert.shop.id, withAlert.trip.id);
    if (!flagged) throw new Error("manifest missing");
    // Lift the flag and compare everything else: the alert moved nothing.
    const strip = (manifest: typeof flagged) => ({
      ...manifest,
      divers: manifest.divers.map(
        ({ medicalAlert: _alert, medicalAlertRelease: _r, ...diver }) => diver,
      ),
    });
    await withAlert.db.update(waiverRecords).set({ medicalAlert: null });
    const unflagged = await getTripManifest(withAlert.db, withAlert.shop.id, withAlert.trip.id);
    if (!unflagged) throw new Error("manifest missing");
    expect(strip(flagged)).toEqual(strip(unflagged));
  });

  it("reads the text for an admitted reader, by seat and for the whole departure", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    expect(
      await medicalAlertForSeat(db, { shopId: shop.id, tripId: trip.id, bookingId: booking.id }),
    ).toEqual({
      personId: person.id,
      text: alert,
    });
    const alerts = await medicalAlertsForTrip(db, shop.id, trip.id);
    expect(alerts.get(booking.id)?.text).toBe(alert);
    expect([...alerts.values()].every((entry) => entry.text.length > 0)).toBe(true);
  });

  it("answers nothing for a seat on another departure or of another shop", async () => {
    const { db, shop, trip, booking } = await signedWith(alert);
    expect(
      await medicalAlertForSeat(db, {
        shopId: shop.id,
        tripId: "00000000-0000-4000-8000-000000000000",
        bookingId: booking.id,
      }),
    ).toBeNull();
    expect(
      await medicalAlertForSeat(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        tripId: trip.id,
        bookingId: booking.id,
      }),
    ).toBeNull();
  });

  it("withholds the flag and the text on a held seat", async () => {
    const { db, shop, trip, booking } = await signedWith(alert);
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: now, identityBookedAs: "Someone Else" })
      .where(eq(bookings.id, booking.id));
    const manifest = await getTripManifest(db, shop.id, trip.id);
    expect(manifest?.divers.find((diver) => diver.bookingId === booking.id)?.medicalAlert).toBe(
      false,
    );
    expect(
      await medicalAlertForSeat(db, { shopId: shop.id, tripId: trip.id, bookingId: booking.id }),
    ).toBeNull();
    expect((await medicalAlertsForTrip(db, shop.id, trip.id)).has(booking.id)).toBe(false);
  });

  it("follows the standing release: signing again with nothing clears the flag", async () => {
    const { db, shop, trip, booking, person, template } = await signedWith(alert);
    await recordWaiverTemplate(db, {
      shopId: shop.id,
      body: `${template.body}\n\nNew terms.`,
      material: true,
    });
    const again = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id, now });
    if (!again.ok) throw new Error("expected a fresh link");
    await completeWaiver(db, again.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
      medicalAlert: "",
      now,
    });
    const manifest = await getTripManifest(db, shop.id, trip.id);
    expect(manifest?.divers.find((diver) => diver.bookingId === booking.id)?.medicalAlert).toBe(
      false,
    );
    expect(
      await medicalAlertForSeat(db, { shopId: shop.id, tripId: trip.id, bookingId: booking.id }),
    ).toBeNull();
  });
});

/**
 * Domain reviews S3/S4, security review 2 L-1/L-2: a fresh link never carries
 * an earlier release's words (the link is a bearer capability that may not be
 * in the diver's hands). It says only that the person's latest signed release
 * here carried an alert, so the diver writes it again if it still applies.
 */
describe("medicalAlertPrefill", () => {
  /** A new release for the person, not yet signed: what the shop's next "Send waiver" opens. */
  async function pendingFor(db: AppDb, personId: string) {
    const [signed] = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.personId, personId))
      .limit(1);
    if (!signed) throw new Error("signed record missing");
    seq += 1;
    const record = await insertWaiverRecord(db, {
      shopId: signed.shopId,
      bookingId: null,
      personId,
      templateId: signed.templateId,
      templateTitle: signed.templateTitle,
      templateVersion: signed.templateVersion,
      templateGeneration: signed.templateGeneration,
      templateBody: signed.templateBody,
      status: "pending",
    });
    return record;
  }

  async function freshLinkAfterSigning(medicalAlert: string) {
    const context = await signedWith(medicalAlert);
    return { ...context, record: await pendingFor(context.db, context.person.id) };
  }

  it("says the latest signed release here carried an alert, and never carries its words", async () => {
    const { db, record } = await freshLinkAfterSigning(alert);
    expect(record.medicalAlert).toBeNull();
    const prefill = await medicalAlertPrefill(db, record, null);
    expect(prefill).toEqual({ draft: null, earlierAlert: true });
    expect(JSON.stringify(prefill)).not.toContain("EpiPen");
  });

  it("prefers the link's own draft, even a blank one the diver saved, and adds no note", async () => {
    const { db, record } = await freshLinkAfterSigning(alert);
    expect(
      await medicalAlertPrefill(db, record, {
        medicalAlert: "Inhaler in my BCD pocket.",
        medicalAnswers: null,
      }),
    ).toEqual({ draft: "Inhaler in my BCD pocket.", earlierAlert: false });
    // A saved draft with the box cleared stays cleared.
    expect(
      await medicalAlertPrefill(db, record, { medicalAlert: null, medicalAnswers: clearAnswers }),
    ).toEqual({ draft: null, earlierAlert: false });
  });

  it("reads only the latest signed release: an alert the diver cleared on purpose stays cleared", async () => {
    const { db, shop, booking, person, template } = await signedWith(alert);
    await recordWaiverTemplate(db, {
      shopId: shop.id,
      body: `${template.body}\n\nNew terms.`,
      material: true,
    });
    const again = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id, now });
    if (!again.ok) throw new Error("expected a fresh link");
    const cleared = await completeWaiver(db, again.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
      medicalAlert: "",
      now: new Date(now.getTime() + 60_000),
    });
    if (!cleared.ok) throw new Error(`expected a signature, got ${cleared.reason}`);
    const pending = await pendingFor(db, person.id);
    expect(await medicalAlertPrefill(db, pending, null)).toEqual({
      draft: null,
      earlierAlert: false,
    });
  });

  it("says nothing on a held seat's link (defense in depth: the page renders no form there)", async () => {
    const { db, booking, record } = await freshLinkAfterSigning(alert);
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: now })
      .where(eq(bookings.id, booking.id));
    expect(await medicalAlertPrefill(db, { ...record, bookingId: booking.id }, null)).toEqual({
      draft: null,
      earlierAlert: false,
    });
  });

  it("reads the record's person at render, so a link moved to someone else says nothing", async () => {
    const { db, shop, record } = await freshLinkAfterSigning(alert);
    const someoneElse = await insertPerson(db, shop.id, { fullName: "Someone Else" });
    await db
      .update(waiverRecords)
      .set({ personId: someoneElse.id })
      .where(eq(waiverRecords.id, record.id));
    const [moved] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, record.id));
    if (!moved) throw new Error("moved record missing");
    expect(await medicalAlertPrefill(db, moved, null)).toEqual({
      draft: null,
      earlierAlert: false,
    });
  });
});

/** A staffer of `shopId` with `roles`, active unless told otherwise. */
async function staffer(
  db: AppDb,
  shopId: string,
  roles: Role[],
  opts: { status?: "active" | "disabled" } = {},
): Promise<string> {
  seq += 1;
  const person = await insertPerson(db, shopId, { fullName: `Alert Staff ${seq}`, roles });
  await insertUserAccount(db, person.id, {
    email: `alert.staff.${seq}@example.com`,
    status: opts.status ?? "active",
  });
  return person.id;
}

async function trailLines(db: AppDb, personId: string, code: string) {
  return db
    .select({
      actor: activityEvents.actorPersonId,
      params: activityEvents.params,
    })
    .from(activityEvents)
    .where(and(eq(activityEvents.subjectPersonId, personId), eq(activityEvents.code, code)));
}

/**
 * **The medical-inclusive packet**: active shop staff may print; the
 * print is the read, one `medical_alert_printed` line per diver on the sheet.
 */
/** Both halves, as the page runs them once the packet is known to be printable. */
async function printMedicalAlerts(
  db: AppDb,
  input: { shopId: string; tripId: string; printerId: string },
) {
  const read = await readMedicalAlertsForPrint(db, input);
  if (!read.ok) return read;
  return recordMedicalAlertsPrint(db, { ...input, read });
}

describe("the medical alerts a phone saves", () => {
  it("hands over only the words whose trail line was taken", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    const reader = await staffer(db, shop.id, ["owner"]);
    const input = { shopId: shop.id, tripId: trip.id, readerId: reader, bookingIds: [booking.id] };
    const refuse = vi.spyOn(operations, "recordDiverActivity").mockResolvedValue(false);
    try {
      const refused = await medicalAlertsForOfflineSave(db, input);
      expect(refused.ok && refused.body.words).toEqual({});
      expect(await trailLines(db, person.id, "medical_alert_saved_offline")).toEqual([]);
    } finally {
      refuse.mockRestore();
    }
    const saved = await medicalAlertsForOfflineSave(db, input);
    expect(saved.ok && saved.body.words[booking.id]?.text).toBe(alert);
    expect(await trailLines(db, person.id, "medical_alert_saved_offline")).toHaveLength(1);
  });
});

describe("the medical alerts print", () => {
  it("reads the words and writes nothing until the print is recorded (issue #3727)", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    const owner = await staffer(db, shop.id, ["owner"]);
    const input = { shopId: shop.id, tripId: trip.id, printerId: owner };
    const read = await readMedicalAlertsForPrint(db, input);
    if (!read.ok) throw new Error("expected a read");
    expect([...read.printed.texts]).toEqual([[booking.id, alert]]);
    // A packet that then cannot render stops here: no line for a copy that never existed.
    expect(await trailLines(db, person.id, "medical_alert_printed")).toEqual([]);
    const printed = await recordMedicalAlertsPrint(db, { ...input, read });
    if (!printed.ok) throw new Error("expected a recorded print");
    expect([...printed.printed.texts]).toEqual([[booking.id, alert]]);
    expect(await trailLines(db, person.id, "medical_alert_printed")).toHaveLength(1);
  });

  it("hands a sheet only the words whose trail line was taken", async () => {
    const { db, shop, trip, person } = await signedWith(alert);
    const owner = await staffer(db, shop.id, ["owner"]);
    const input = { shopId: shop.id, tripId: trip.id, printerId: owner };
    const read = await readMedicalAlertsForPrint(db, input);
    if (!read.ok) throw new Error("expected a read");
    // The printer is removed between the read and the write: the trail refuses the line.
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: now })
      .where(eq(peopleWithRemoved.id, owner));
    const printed = await recordMedicalAlertsPrint(db, { ...input, read });
    expect(printed).toEqual({ ok: false });
    expect(await trailLines(db, person.id, "medical_alert_printed")).toEqual([]);
  });

  it("refuses disclosure if staff access is disabled after the read", async () => {
    const { db, shop, trip, person } = await signedWith(alert);
    const printer = await staffer(db, shop.id, ["crew"]);
    const input = { shopId: shop.id, tripId: trip.id, printerId: printer };
    const read = await readMedicalAlertsForPrint(db, input);
    if (!read.ok) throw new Error("expected a read");
    await db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, printer));
    const printed = await recordMedicalAlertsPrint(db, { ...input, read });
    expect(printed).toEqual({ ok: false });
    expect(await trailLines(db, person.id, "medical_alert_printed")).toEqual([]);
  });

  it("refuses a packet after access is disabled even when no alerts were read", async () => {
    const { db, shop, trip } = await signedWith(alert);
    const printer = await staffer(db, shop.id, ["crew"]);
    const input = { shopId: shop.id, tripId: trip.id, printerId: printer };
    const read = await readMedicalAlertsForPrint(db, input);
    if (!read.ok) throw new Error("expected a read");
    const emptyRead = { ...read, printed: { ...read.printed, texts: new Map() }, divers: [] };
    await db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, printer));
    expect(await recordMedicalAlertsPrint(db, { ...input, read: emptyRead })).toEqual({
      ok: false,
    });
  });

  it("refuses the whole packet when a diver's audit line cannot be recorded", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    const printer = await staffer(db, shop.id, ["crew"]);
    const input = { shopId: shop.id, tripId: trip.id, printerId: printer };
    const read = await readMedicalAlertsForPrint(db, input);
    if (!read.ok) throw new Error("expected a read");
    const missingId = "00000000-0000-4000-8000-000000000000";
    const partial = {
      ...read,
      printed: {
        ...read.printed,
        texts: new Map([
          [booking.id, alert],
          [missingId, "alert"],
        ]),
      },
      divers: [...read.divers, { bookingId: missingId, personId: missingId }],
    };
    expect(await recordMedicalAlertsPrint(db, { ...input, read: partial })).toEqual({ ok: false });
    expect(await trailLines(db, person.id, "medical_alert_printed")).toHaveLength(1);
  });

  it("refuses the packet when staff access is disabled during the audit", async () => {
    const { db, shop, trip, person } = await signedWith(alert);
    const printer = await staffer(db, shop.id, ["crew"]);
    const input = { shopId: shop.id, tripId: trip.id, printerId: printer };
    const read = await readMedicalAlertsForPrint(db, input);
    if (!read.ok) throw new Error("expected a read");
    const record = operations.recordDiverActivity;
    const spy = vi.spyOn(operations, "recordDiverActivity").mockImplementation(async (...args) => {
      const result = await record(...args);
      await db
        .update(userAccounts)
        .set({ status: "disabled" })
        .where(eq(userAccounts.personId, printer));
      return result;
    });
    try {
      expect(await recordMedicalAlertsPrint(db, { ...input, read })).toEqual({ ok: false });
      expect(await trailLines(db, person.id, "medical_alert_printed")).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("hands every staff role every alert on the departure, one trail line per printed diver", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    for (const [index, role] of (
      ["owner", "manager", "crew", "instructor", "divemaster", "captain"] as const
    ).entries()) {
      const printer = await staffer(db, shop.id, [role]);
      const printed = await printMedicalAlerts(db, {
        shopId: shop.id,
        tripId: trip.id,
        printerId: printer,
      });
      if (!printed.ok) throw new Error(`expected the ${role} to print`);
      expect([...printed.printed.texts]).toEqual([[booking.id, alert]]);
      expect(printed.printed.printedAt).toEqual(nowDate());
      expect(printed.printed.printedBy).toMatch(/^Alert Staff /);
      const lines = await trailLines(db, person.id, "medical_alert_printed");
      expect(lines).toHaveLength(index + 1);
      expect(lines.at(-1)).toMatchObject({ actor: printer, params: { departure: trip.id } });
    }
  });

  it("writes a line for every print, even one straight after another", async () => {
    const { db, shop, trip, person } = await signedWith(alert);
    const owner = await staffer(db, shop.id, ["owner"]);
    for (let print = 0; print < 2; print++) {
      const printed = await printMedicalAlerts(db, {
        shopId: shop.id,
        tripId: trip.id,
        printerId: owner,
      });
      expect(printed.ok).toBe(true);
    }
    expect(await trailLines(db, person.id, "medical_alert_printed")).toHaveLength(2);
  });

  it("refuses a disabled manager and another shop's owner, and writes nothing", async () => {
    const { db, shop, trip, person } = await signedWith(alert);
    const [elsewhere] = await db.select({ id: shops.id }).from(shops).where(ne(shops.id, shop.id));
    if (!elsewhere) throw new Error("expected a second seeded shop");
    const refused = [
      await staffer(db, shop.id, ["manager"], { status: "disabled" }),
      await staffer(db, elsewhere.id, ["owner"]),
    ];
    for (const printerId of refused) {
      await expect(
        printMedicalAlerts(db, { shopId: shop.id, tripId: trip.id, printerId }),
      ).resolves.toEqual({ ok: false, reason: "forbidden" });
    }
    expect(await trailLines(db, person.id, "medical_alert_printed")).toEqual([]);
  });

  it("answers not found for another shop's departure or one that is gone", async () => {
    const { db, shop, trip, person } = await signedWith(alert);
    const owner = await staffer(db, shop.id, ["owner"]);
    const [otherShopTrip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(ne(tripsWithDeleted.shopId, shop.id))
      .limit(1);
    if (otherShopTrip) {
      await expect(
        printMedicalAlerts(db, { shopId: shop.id, tripId: otherShopTrip.id, printerId: owner }),
      ).resolves.toEqual({ ok: false, reason: "not_found" });
    }
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: now })
      .where(eq(tripsWithDeleted.id, trip.id));
    await expect(
      printMedicalAlerts(db, { shopId: shop.id, tripId: trip.id, printerId: owner }),
    ).resolves.toEqual({ ok: false, reason: "not_found" });
    expect(await trailLines(db, person.id, "medical_alert_printed")).toEqual([]);
  });

  it("prints no words for a held seat", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: now, identityBookedAs: "Someone Else" })
      .where(eq(bookings.id, booking.id));
    const owner = await staffer(db, shop.id, ["owner"]);
    const printed = await printMedicalAlerts(db, {
      shopId: shop.id,
      tripId: trip.id,
      printerId: owner,
    });
    if (!printed.ok) throw new Error("expected a print");
    expect(printed.printed.texts.has(booking.id)).toBe(false);
    expect(await trailLines(db, person.id, "medical_alert_printed")).toEqual([]);
  });
});

/**
 * **"Emergency: show the alert"**: any active staffer of the
 * shop, on the day; every read its own `medical_alert_emergency_read` line.
 */
describe("emergencyReadMedicalAlert", () => {
  async function leavingAt(db: AppDb, tripId: string, startsAt: Date) {
    await db
      .update(tripsWithDeleted)
      .set({ startsAt, endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000) })
      .where(eq(tripsWithDeleted.id, tripId));
  }
  const DAY_MS = 24 * 60 * 60 * 1000;

  it("hands an instructor not on the crew the words today and records every read, two in a row included", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    await leavingAt(db, trip.id, nowDate());
    const instructor = await staffer(db, shop.id, ["instructor"]);
    for (let read = 0; read < 2; read++) {
      await expect(
        emergencyReadMedicalAlert(db, {
          shopId: shop.id,
          tripId: trip.id,
          bookingId: booking.id,
          readerId: instructor,
        }),
      ).resolves.toEqual({ ok: true, text: alert });
    }
    const lines = await trailLines(db, person.id, "medical_alert_emergency_read");
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatchObject({ actor: instructor, params: { departure: trip.id } });
    }
    // Never filed as an ordinary read.
    expect(await trailLines(db, person.id, "medical_alert_read")).toEqual([]);
  });

  it("refuses tomorrow as not yet open and yesterday as over, and writes nothing", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    const instructor = await staffer(db, shop.id, ["instructor"]);
    for (const [offset, reason] of [
      [DAY_MS, "not_yet"],
      [-DAY_MS, "closed"],
    ] as const) {
      await leavingAt(db, trip.id, new Date(nowDate().getTime() + offset));
      await expect(
        emergencyReadMedicalAlert(db, {
          shopId: shop.id,
          tripId: trip.id,
          bookingId: booking.id,
          readerId: instructor,
        }),
      ).resolves.toEqual({ ok: false, reason });
    }
    expect(await trailLines(db, person.id, "medical_alert_emergency_read")).toEqual([]);
  });

  it("refuses a disabled staffer, another shop's staff, and a seat on another departure", async () => {
    const { db, shop, trip, booking, person } = await signedWith(alert);
    await leavingAt(db, trip.id, nowDate());
    const [elsewhere] = await db.select({ id: shops.id }).from(shops).where(ne(shops.id, shop.id));
    if (!elsewhere) throw new Error("expected a second seeded shop");
    for (const readerId of [
      await staffer(db, shop.id, ["divemaster"], { status: "disabled" }),
      await staffer(db, elsewhere.id, ["owner"]),
    ]) {
      await expect(
        emergencyReadMedicalAlert(db, {
          shopId: shop.id,
          tripId: trip.id,
          bookingId: booking.id,
          readerId,
        }),
      ).resolves.toEqual({ ok: false });
    }
    // Today's other departure, named with this seat, reads nothing.
    const [other] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(and(eq(tripsWithDeleted.shopId, shop.id), ne(tripsWithDeleted.id, trip.id)))
      .limit(1);
    if (!other) throw new Error("expected a second departure");
    await leavingAt(db, other.id, nowDate());
    const instructor = await staffer(db, shop.id, ["instructor"]);
    await expect(
      emergencyReadMedicalAlert(db, {
        shopId: shop.id,
        tripId: other.id,
        bookingId: booking.id,
        readerId: instructor,
      }),
    ).resolves.toEqual({ ok: false });
    expect(await trailLines(db, person.id, "medical_alert_emergency_read")).toEqual([]);
  });
});

describe("a reader removed between the permission check and the read", () => {
  it.each(["offline save", "print"] as const)("gets no words for the %s", async (door) => {
    const { db, shop, trip, booking } = await signedWith(alert);
    const readerId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const racing = withRacingStatement(db, /^select "full_name" from /, (executor) =>
      executor
        .update(peopleWithRemoved)
        .set({ deletedAt: now })
        .where(eq(peopleWithRemoved.id, readerId)),
    );
    const where = { shopId: shop.id, tripId: trip.id };
    expect(
      door === "print"
        ? await readMedicalAlertsForPrint(racing, { ...where, printerId: readerId })
        : await medicalAlertsForOfflineSave(racing, {
            ...where,
            readerId,
            bookingIds: [booking.id],
          }),
    ).toEqual({ ok: false, reason: "forbidden" });
  });
});
