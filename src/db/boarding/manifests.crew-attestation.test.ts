import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { personRoles, rollCallEventsBothSubjects, shops, tripAssignments } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { type RollCallCheckpoint, rollCallCompleteness } from "@/lib/boarding/manifests";
import { serializeManifests } from "@/lib/boarding/offline-manifests";
import { log } from "@/lib/platform/log";
import { nowDate, nowMs } from "@/lib/time/clock";
import { manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { getTripManifest, getTripManifests, recordCrewRollCall, recordRollCall } from "./manifests";
import { capturedBasis } from "./manifests.test-support";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

describe("crew aboard attestation (in-memory PGlite)", () => {
  // Since ADR 20260803-per-person-crew-roll-call the attested count is one of
  // two crew halves: every crew member the trip *names* also needs a result of
  // their own. Tests below that assert a checkpoint closes say both halves out
  // loud; the ones asserting it stays open are untouched.
  async function accountForEveryCrewMember(
    db: Awaited<ReturnType<typeof manifestContext>>["db"],
    shopId: string,
    tripId: string,
    staffId: string,
    checkpoint: RollCallCheckpoint,
  ) {
    const manifest = await getTripManifest(db, shopId, tripId, checkpoint);
    for (const member of manifest?.crew ?? []) {
      const outcome = await recordCrewRollCall(db, {
        shopId,
        tripId,
        personId: member.id,
        recordedByPersonId: staffId,
        status: "boarded",
        checkpoint,
      });
      if (!outcome.ok) throw new Error(`could not account for crew: ${outcome.reason}`);
    }
  }

  async function boardEveryDiver(
    db: Awaited<ReturnType<typeof manifestContext>>["db"],
    shopId: string,
    tripId: string,
    staffId: string,
    checkpoint: RollCallCheckpoint,
  ) {
    const roster = await getTripRoster(db, shopId, tripId);
    for (const entry of roster) {
      const outcome = await recordRollCall(db, {
        shopId,
        tripId,
        bookingId: entry.booking.id,
        recordedByPersonId: staffId,
        // An after-dive checkpoint is a head count, so readiness never refuses
        // here — which is exactly what makes "every diver counted" reachable
        // without also fixing the seed's waiver state.
        status: "boarded",
        checkpoint,
      });
      if (!outcome.ok) throw new Error(`could not board a diver: ${outcome.reason}`);
    }
  }

  it("does not read the checkpoint complete with every diver counted and the crew uncalled", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await boardEveryDiver(db, shop.id, reef.id, staff.id, "after_dive_1");

    const manifest = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    // The precondition the old divers-only rule called "complete".
    expect(manifest?.summary.awaiting).toBe(0);
    expect(manifest?.summary.totalDivers).toBeGreaterThan(0);
    // The seed crews every charter, so there really are people unaccounted for.
    expect(manifest?.crew.length).toBeGreaterThan(0);
    expect(manifest?.completeness).toMatchObject({
      complete: false,
      diversAccountedFor: true,
      crewAccountedFor: false,
      reason: "crew_awaiting",
    });

    // Calling each of them by name is what closes it.
    await accountForEveryCrewMember(db, shop.id, reef.id, staff.id, "after_dive_1");
    expect(
      (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.completeness,
    ).toMatchObject({
      complete: true,
      diversAccountedFor: true,
      crewAccountedFor: true,
      reason: null,
    });
  });

  it("re-opens a closed checkpoint when another crew member is assigned afterwards", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await boardEveryDiver(db, shop.id, reef.id, staff.id, "after_dive_1");
    const assigned =
      (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.crew.length ?? 0;
    await accountForEveryCrewMember(db, shop.id, reef.id, staff.id, "after_dive_1");
    expect(
      (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.completeness.complete,
    ).toBe(true);

    // Completeness reads the assignment list *now*, so a person added after
    // the crew were called re-opens the checkpoint rather than riding on the
    // results already recorded against everybody else.
    const staffRows = await listStaff(db, shop.id);
    const assignedIds = new Set(
      (
        await db
          .select({ personId: tripAssignments.personId })
          .from(tripAssignments)
          .where(eq(tripAssignments.tripId, reef.id))
      ).map((row) => row.personId),
    );
    const extra = staffRows.find((row) => !assignedIds.has(row.person.id));
    if (!extra) throw new Error("seed should have a staff member not on this trip");
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: extra.person.id });

    const reopened = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    expect(reopened?.crew.length).toBe(assigned + 1);
    expect(reopened?.completeness).toMatchObject({ complete: false, reason: "crew_awaiting" });
  });

  /**
   * The one thing an empty crew list must never be is a free pass (ADR
   * 20260804-crew-roll-call-is-per-person). It is a scheduling gap, not
   * evidence that nobody else was aboard, and the manifest answers it with
   * "Add crew to trip" rather than a number to type.
   */
  it("holds the checkpoint open on a trip with nobody on the crew at all", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await boardEveryDiver(db, shop.id, reef.id, staff.id, "after_dive_1");
    await db.delete(tripAssignments).where(eq(tripAssignments.tripId, reef.id));

    const manifest = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    expect(manifest?.crew).toEqual([]);
    expect(manifest?.completeness).toMatchObject({
      complete: false,
      diversAccountedFor: true,
      crewAccountedFor: false,
      reason: "crew_none_assigned",
      crewReason: "crew_none_assigned",
    });
  });

  /**
   * DOM-H1, the per-person rule (ADR 20260803-per-person-crew-roll-call, ADR
   * 20260804-crew-roll-call-is-per-person). Each assigned crew member is a
   * roll-call subject of their own — a `people.id`, never a booking, so
   * `roll_call_events.booking_id` stays `notNull` and the safety spine's
   * invariant is untouched.
   */
  describe("per-person crew roll call", () => {
    it("keeps the checkpoint open while a named crew member is unaccounted for", async () => {
      const { db, shop, reef, staff } = await manifestContext();
      await boardEveryDiver(db, shop.id, reef.id, staff.id, "after_dive_1");
      const crew = (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.crew ?? [];
      expect(crew.length).toBeGreaterThan(1);

      // Every diver is counted. The checkpoint stays open until each named
      // crew member has a result too.
      const [first, ...rest] = crew;
      if (!first) throw new Error("crew missing");
      expect(
        (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.completeness,
      ).toMatchObject({ complete: false, crewAccountedFor: false, reason: "crew_awaiting" });

      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: first.id,
          recordedByPersonId: staff.id,
          status: "boarded",
          checkpoint: "after_dive_1",
        }),
      ).resolves.toMatchObject({ ok: true });
      const partial = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
      expect(partial?.crew.find((member) => member.id === first.id)?.rollCall).toMatchObject({
        state: "boarded",
        recordedByName: staff.fullName,
      });
      expect(partial?.completeness).toMatchObject({ complete: false, reason: "crew_awaiting" });

      for (const member of rest) {
        await recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: member.id,
          recordedByPersonId: staff.id,
          status: "boarded",
          checkpoint: "after_dive_1",
        });
      }
      expect(
        (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.completeness,
      ).toMatchObject({ complete: true, crewAccountedFor: true, reason: null });
    });

    it("re-opens the checkpoint when a crew member does not come back from a dive", async () => {
      const { db, shop, reef, staff } = await manifestContext();
      await boardEveryDiver(db, shop.id, reef.id, staff.id, "after_dive_1");
      await accountForEveryCrewMember(db, shop.id, reef.id, staff.id, "after_dive_1");
      const crew = (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.crew ?? [];
      expect(
        (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.completeness.complete,
      ).toBe(true);

      const missing = crew[0];
      if (!missing) throw new Error("crew missing");
      // A later event supersedes the earlier one without rewriting it — the
      // divemaster who surfaced then went back down for a lost weight belt.
      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: missing.id,
          recordedByPersonId: staff.id,
          status: "not_boarded",
          checkpoint: "after_dive_1",
          occurredAt: new Date(nowMs() + 60_000),
        }),
      ).resolves.toMatchObject({ ok: true });

      const reopened = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
      // Loudest reason on the boat: a human has said somebody in the water has
      // not come back.
      expect(reopened?.completeness).toMatchObject({
        complete: false,
        crewAccountedFor: false,
        reason: "crew_not_back_aboard",
      });
      // Both rows survive; nothing was edited in place.
      expect(
        await db
          .select()
          .from(rollCallEventsBothSubjects)
          .where(
            and(
              eq(rollCallEventsBothSubjects.tripId, reef.id),
              eq(rollCallEventsBothSubjects.crewPersonId, missing.id),
            ),
          ),
      ).toHaveLength(2);
    });

    it("applies a retried offline sync exactly once, however many times it arrives", async () => {
      const { db, shop, reef, staff } = await manifestContext();
      const crew = (await getTripManifest(db, shop.id, reef.id))?.crew ?? [];
      const member = crew[0];
      if (!member) throw new Error("crew missing");
      const now = nowMs();
      const offlineInput = {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        status: "boarded" as const,
        checkpoint: "after_dive_1" as const,
        source: "offline" as const,
        clientEventId: "44444444-4444-4444-8444-444444444444",
        offlineSnapshotSavedAt: new Date(now - 2 * 60 * 60 * 1000),
        occurredAt: new Date(now - 60 * 60 * 1000),
      };

      const first = await recordCrewRollCall(db, offlineInput);
      const replay = await recordCrewRollCall(db, offlineInput);
      expect(first).toMatchObject({ ok: true });
      // Answered `ok`, so the device marks it settled and stops holding the
      // record alive — but nothing was written the second time.
      expect(replay).toMatchObject({ ok: true, duplicate: true });
      expect(
        (await db.select().from(rollCallEventsBothSubjects)).filter(
          (event) => event.clientEventId === offlineInput.clientEventId,
        ),
      ).toHaveLength(1);
      // The row records where it came from, which is what makes an offline
      // result auditable afterwards rather than indistinguishable from a tap.
      const [written] = (await db.select().from(rollCallEventsBothSubjects)).filter(
        (event) => event.clientEventId === offlineInput.clientEventId,
      );
      expect(written?.source).toBe("offline");

      // Independent opposing live evidence and a delayed tap are retained together.
      await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        checkpoint: "after_dive_1",
        occurredAt: new Date(now - 10 * 60 * 1000),
      });
      await expect(
        recordCrewRollCall(db, {
          ...offlineInput,
          clientEventId: "55555555-5555-4555-8555-555555555555",
          occurredAt: new Date(now - 30 * 60 * 1000),
        }),
      ).resolves.toMatchObject({ ok: true });
      // And the live correction still stands — a divemaster the boat says did
      // not come back cannot be quietly re-boarded by a late sync.
      const reread = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
      expect(reread?.crew.find((entry) => entry.id === member.id)?.rollCall).toMatchObject({
        state: "not_boarded",
        evidenceConflict: true,
      });
    });

    it("undoes only a named offline crew statement while independent missing evidence remains", async () => {
      vi.mocked(log).mockClear();
      const { db, shop, reef, staff } = await manifestContext();
      const crew = (await getTripManifest(db, shop.id, reef.id))?.crew ?? [];
      const member = crew[0];
      if (!member) throw new Error("crew missing");
      const now = nowMs();
      const base = {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        checkpoint: "after_dive_1" as const,
        source: "offline" as const,
        offlineSnapshotSavedAt: new Date(now - 2 * 60 * 60 * 1000),
      };
      const mine = "a1a1a1a1-1111-4111-8111-a1a1a1a1a1a1";

      await expect(
        recordCrewRollCall(db, {
          ...base,
          status: "not_boarded",
          clientEventId: mine,
          occurredAt: new Date(now - 70 * 60 * 1000),
        }),
      ).resolves.toMatchObject({ ok: true });
      const other = await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        checkpoint: "after_dive_1",
        status: "not_boarded",
        occurredAt: new Date(now - 65 * 60 * 1000),
      });
      await expect(
        recordCrewRollCall(db, {
          ...base,
          status: "cleared",
          clientEventId: "b2b2b2b2-2222-4222-8222-b2b2b2b2b2b2",
          retractsClientEventId: mine,
          occurredAt: new Date(now - 60 * 60 * 1000),
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(log).not.toHaveBeenCalledWith(
        "manifest.offline_retraction_superseded",
        "warn",
        expect.anything(),
      );
      if (!other.ok) throw new Error("fixture other-device mark refused");
      const retained = await db.select().from(rollCallEventsBothSubjects);
      const target = retained.find((row) => row.clientEventId === mine);
      expect(target?.statementStatus).toBe("not_boarded");
      expect(retained.find((row) => row.retractsEventId === target?.id)?.statementStatus).toBe(
        "cleared",
      );
      expect(retained.find((row) => row.id === other.eventId)?.statementStatus).toBe("not_boarded");
      expect(
        (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.crew.find(
          (entry) => entry.id === member.id,
        )?.rollCall,
      ).toMatchObject({ state: "not_boarded" });

      const shown = (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.crew.find(
        (row) => row.id === member.id,
      );
      expect(shown?.rollCallContext?.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: `server:${other.eventId}`, status: "not_boarded" }),
        ]),
      );
      const standing = "c3c3c3c3-3333-4333-8333-c3c3c3c3c3c3";
      await expect(
        recordCrewRollCall(db, {
          ...base,
          status: "not_boarded",
          clientEventId: standing,
          ...capturedBasis(shown?.rollCallContext),
          occurredAt: new Date(now - 50 * 60 * 1000),
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        recordCrewRollCall(db, {
          ...base,
          status: "cleared",
          clientEventId: "d4d4d4d4-4444-4444-8444-d4d4d4d4d4d4",
          retractsClientEventId: standing,
          observedEvidenceIds: [`client:${standing}`],
          meetingDay: 0,
          occurredAt: new Date(now - 49 * 60 * 1000),
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(
        (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.crew.find(
          (entry) => entry.id === member.id,
        )?.rollCall,
      ).toBeUndefined();
    });

    it("refuses an offline crew event without a saved copy or idempotency identity", async () => {
      const { db, shop, reef, staff } = await manifestContext();
      const crew = (await getTripManifest(db, shop.id, reef.id))?.crew ?? [];
      const member = crew[0];
      if (!member) throw new Error("crew missing");
      const base = {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        status: "boarded" as const,
        source: "offline" as const,
      };

      // Missing saved-copy context is refused. A backward clock with an
      // actual saved copy is covered by manifests-legacy-clock-change.test.ts.
      await expect(
        recordCrewRollCall(db, {
          ...base,
          clientEventId: "66666666-6666-4666-8666-666666666666",
          offlineSnapshotSavedAt: undefined,
          occurredAt: new Date(nowMs() - 2 * 60 * 60 * 1000),
        }),
      ).resolves.toEqual({ ok: false, reason: "snapshot_invalid" });

      // No idempotency key means the write is not replay-safe, so it is not
      // accepted at all rather than accepted once and duplicated on retry.
      await expect(
        recordCrewRollCall(db, {
          ...base,
          clientEventId: undefined,
          offlineSnapshotSavedAt: nowDate(),
          occurredAt: nowDate(),
        }),
      ).resolves.toEqual({ ok: false, reason: "snapshot_invalid" });

      // Nothing was written by either, so the checkpoint stays open — the
      // fail-closed direction.
      expect(
        await db
          .select()
          .from(rollCallEventsBothSubjects)
          .where(eq(rollCallEventsBothSubjects.tripId, reef.id)),
      ).toHaveLength(0);
    });

    it("undoes a mis-tap with a cleared event, returning the crew member to awaiting", async () => {
      const { db, shop, reef, staff } = await manifestContext();
      const crew = (await getTripManifest(db, shop.id, reef.id))?.crew ?? [];
      const member = crew[0];
      if (!member) throw new Error("crew missing");
      const first = await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      });
      if (!first.ok) throw new Error("fixture mark refused");
      const shown = (await getTripManifest(db, shop.id, reef.id))?.crew.find(
        (row) => row.id === member.id,
      );
      await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        status: "cleared",
        ...capturedBasis(shown?.rollCallContext),
        retractsEventId: first.eventId,
        occurredAt: new Date(nowMs() + 60_000),
      });
      const manifest = await getTripManifest(db, shop.id, reef.id);
      expect(manifest?.crew.find((entry) => entry.id === member.id)?.rollCall).toBeUndefined();
    });

    it("carries a dock-side absence forward, and never carries an after-dive one", async () => {
      const { db, shop, reef, staff } = await manifestContext();
      const crew = (await getTripManifest(db, shop.id, reef.id))?.crew ?? [];
      const ashore = crew[0];
      if (!ashore) throw new Error("crew missing");
      // Called in sick: never left the dock, which is true of every later
      // checkpoint too — the same rule a diver's result follows (DOM-H3).
      await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: ashore.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        checkpoint: "departure",
      });
      const manifests = await getTripManifests(db, shop.id, reef.id);
      const afterDive = manifests?.find((entry) => entry.checkpoint === "after_dive_1");
      const carried = afterDive?.crew.find((entry) => entry.id === ashore.id)?.rollCall;
      expect(carried).toMatchObject({ state: "not_boarded", implied: true });
      // Carried forward is *accounted for* — they are ashore, not in the water.
      expect(afterDive?.completeness.reason).not.toBe("crew_not_back_aboard");
    });

    it("refuses a subject who is not this trip's crew, another shop's trip, or a bad checkpoint", async () => {
      const { db, shop, reef, staff, booking } = await manifestContext();
      const [otherShop] = await db
        .insert(shops)
        .values({ name: "Other Shop", slug: "other-shop-crew-roll-call", timezone: "UTC" })
        .returning();
      if (!otherShop) throw new Error("second shop insert failed");
      const crew = (await getTripManifest(db, shop.id, reef.id))?.crew ?? [];
      const subject = crew[0];
      if (!subject) throw new Error("crew missing");

      // Tenant scoping, both ways round: another shop's id against this trip,
      // and this shop against a subject who was never rostered here.
      await expect(
        recordCrewRollCall(db, {
          shopId: otherShop.id,
          tripId: reef.id,
          personId: subject.id,
          recordedByPersonId: staff.id,
          status: "boarded",
        }),
      ).resolves.toEqual({ ok: false, reason: "staff_not_found" });

      // A booked diver is not crew — being a person in this shop is not enough
      // to be a subject, because the rule is about the crew this trip *has*.
      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: booking.person.id,
          recordedByPersonId: staff.id,
          status: "boarded",
        }),
      ).resolves.toEqual({ ok: false, reason: "crew_not_assigned" });

      // ...and a diver cannot record one either.
      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: subject.id,
          recordedByPersonId: booking.person.id,
          status: "boarded",
        }),
      ).resolves.toEqual({ ok: false, reason: "staff_not_found" });

      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: subject.id,
          recordedByPersonId: staff.id,
          status: "boarded",
          checkpoint: "after_dive_9",
        }),
      ).resolves.toEqual({ ok: false, reason: "invalid_checkpoint" });

      // Nothing was written by any of the refusals above.
      expect(
        await db
          .select()
          .from(rollCallEventsBothSubjects)
          .where(eq(rollCallEventsBothSubjects.tripId, reef.id)),
      ).toEqual([]);
    });

    /**
     * The subject check proved only "assigned to this
     * trip", while `listTripCrew` reads the crew list through a `person_roles`
     * join filtered to `STAFF_ROLES`. A person who was assigned but held no
     * staff role could therefore carry roll-call events and appear in neither
     * the crew list nor the denominator — a result about somebody the head
     * count could not see. One definition of "on this trip's crew", or the two
     * halves answer differently.
     */
    it("refuses a subject who is assigned but holds no staff role, as the crew list does", async () => {
      const { db, shop, reef, staff, booking } = await manifestContext();
      // A booked diver, rostered onto the trip by a direct insert: assigned,
      // but not staff.
      await db
        .insert(tripAssignments)
        .values({ shopId: shop.id, tripId: reef.id, personId: booking.person.id });
      expect(
        (await getTripManifest(db, shop.id, reef.id))?.crew.some(
          (member) => member.id === booking.person.id,
        ),
      ).toBe(false);
      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: booking.person.id,
          recordedByPersonId: staff.id,
          status: "boarded",
        }),
      ).resolves.toEqual({ ok: false, reason: "crew_not_assigned" });
      expect(
        await db
          .select()
          .from(rollCallEventsBothSubjects)
          .where(eq(rollCallEventsBothSubjects.tripId, reef.id)),
      ).toEqual([]);
    });

    /**
     * `removeStaffMember`, `setStaffRoles`, and
     * erasure all delete a person's `person_roles` rows and none of them
     * touches `trip_assignments`. The crew list read through a
     * `STAFF_ROLES`-filtered join, so somebody leaving the team dropped off
     * *every* trip they had ever crewed — including one where a human had
     * recorded that they **did not come back**. The checkpoint that was open
     * for exactly that reason then read complete, with the event rows still
     * sitting there unread.
     *
     * This is the same class as D3 (which `changeTripCrew` closed for the
     * trip-level unassign) reached through the team-management door instead.
     */
    it("keeps a former staff member on the crew list, so their result still holds the checkpoint open", async () => {
      const { db, shop, reef, staff } = await manifestContext();
      await boardEveryDiver(db, shop.id, reef.id, staff.id, "after_dive_1");
      await accountForEveryCrewMember(db, shop.id, reef.id, staff.id, "after_dive_1");
      const crew = (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.crew ?? [];
      const leaver = crew.find((member) => member.id !== staff.id) ?? crew[0];
      if (!leaver) throw new Error("crew missing");

      // A divemaster who did not surface: the loudest state the manifest has.
      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: leaver.id,
          recordedByPersonId: staff.id,
          status: "not_boarded",
          ...capturedBasis(leaver.rollCallContext),
          checkpoint: "after_dive_1",
          occurredAt: new Date(nowMs() + 60_000),
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(
        (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.completeness,
      ).toMatchObject({ complete: false, reason: "crew_not_back_aboard" });

      // They leave the shop. Every staff role goes; the assignment does not.
      await db
        .delete(personRoles)
        .where(
          and(eq(personRoles.personId, leaver.id), inArray(personRoles.role, [...STAFF_ROLES])),
        );

      const after = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
      // Still named on the boat they sailed on...
      expect(after?.crew.map((member) => member.id)).toContain(leaver.id);
      // ...and the checkpoint they are holding open is still open.
      expect(after?.completeness).toMatchObject({
        complete: false,
        crewAccountedFor: false,
        reason: "crew_not_back_aboard",
      });

      // And they can still be recorded, so the checkpoint can be closed by
      // saying what happened rather than only by deleting the person.
      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: leaver.id,
          recordedByPersonId: staff.id,
          status: "boarded",
          ...capturedBasis(after?.crew.find((row) => row.id === leaver.id)?.rollCallContext),
          checkpoint: "after_dive_1",
          occurredAt: new Date(nowMs() + 120_000),
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(
        (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.completeness,
      ).toMatchObject({ complete: true, reason: null });
    });

    it("still refuses a former staff member who never had a result on the trip", async () => {
      // The D11 rule is unchanged in the direction that matters: history is
      // what keeps somebody visible, not merely having once been staff. A
      // rostered non-staff person with no events stays off the list and off
      // the denominator, so no checkpoint is held open by a ghost.
      const { db, shop, reef, staff, booking } = await manifestContext();
      await db
        .insert(tripAssignments)
        .values({ shopId: shop.id, tripId: reef.id, personId: booking.person.id });

      const manifest = await getTripManifest(db, shop.id, reef.id);
      expect(manifest?.crew.some((member) => member.id === booking.person.id)).toBe(false);
      await expect(
        recordCrewRollCall(db, {
          shopId: shop.id,
          tripId: reef.id,
          personId: booking.person.id,
          recordedByPersonId: staff.id,
          status: "boarded",
        }),
      ).resolves.toEqual({ ok: false, reason: "crew_not_assigned" });
    });

    it("carries each crew member's result into the offline snapshot, with their id", async () => {
      const { db, shop, reef, staff } = await manifestContext();
      const crew = (await getTripManifest(db, shop.id, reef.id))?.crew ?? [];
      const member = crew[0];
      if (!member) throw new Error("crew missing");
      await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      });
      const manifests = await getTripManifests(db, shop.id, reef.id);
      if (!manifests) throw new Error("manifests missing");
      const payload = serializeManifests({
        manifests,
        shop: {
          slug: shop.slug,
          name: shop.name,
          timezone: shop.timezone,
          emergencyReference: shop.emergencyReference,
        },
        resolveBlockerText: (blocker) => blocker.code,
      });
      const departure = payload.manifests.find((entry) => entry.checkpoint === "departure");
      const saved = departure?.crew.find((entry) => entry.fullName === member.fullName);
      expect(saved?.rollCall).toMatchObject({ state: "boarded", recordedByName: staff.fullName });
      // ISO string, not a Date — the snapshot is JSON before it is encrypted.
      expect(typeof saved?.rollCall?.occurredAt).toBe("string");
      // The id rides along (H-20260814-where-diveday-sit-between): it is the subject of a crew roll-call
      // write, and without it the crew half of the head count cannot be
      // recorded on a phone with no signal — which meant an after-dive
      // checkpoint could not be closed at sea at all.
      expect(saved?.id).toBe(member.id);
      expect(departure?.crew.every((entry) => typeof entry.id === "string")).toBe(true);
      // And the crew member nobody counted reads as awaiting there, which is
      // what makes the offline copy fail closed.
      const uncounted = departure?.crew.find((entry) => entry.fullName !== member.fullName);
      expect(uncounted?.rollCall).toBeUndefined();
    });
  });

  it("carries the crew results into the offline snapshot, and the offline copy agrees with the live one", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await boardEveryDiver(db, shop.id, reef.id, staff.id, "after_dive_1");
    const beforeCalling = await getTripManifests(db, shop.id, reef.id);
    if (!beforeCalling) throw new Error("manifests missing");
    const uncalledPayload = serializeManifests({
      manifests: beforeCalling,
      shop: {
        slug: shop.slug,
        name: shop.name,
        timezone: shop.timezone,
        emergencyReference: shop.emergencyReference,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });
    const uncalledAfterDive = uncalledPayload.manifests.find(
      (entry) => entry.checkpoint === "after_dive_1",
    );
    // Nobody called: the dock copy recomputes the same open checkpoint the
    // live page shows, rather than reading "complete" with the crew unaccounted for.
    expect(uncalledAfterDive?.crew.every((member) => member.rollCall === undefined)).toBe(true);
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: uncalledAfterDive?.summary.totalDivers ?? 0,
        awaiting: 0,
        notBackAboard: 0,
        // The dock copy derives the crew half from the snapshot's own crew
        // list, exactly as OfflineManifestView does — which is what makes an
        // older snapshot with no crew results read every crew member as
        // awaiting rather than as accounted for.
        crew: uncalledAfterDive?.crew ?? [],
      }),
    ).toMatchObject({ complete: false, reason: "crew_awaiting" });

    await accountForEveryCrewMember(db, shop.id, reef.id, staff.id, "after_dive_1");

    const manifests = await getTripManifests(db, shop.id, reef.id);
    if (!manifests) throw new Error("manifests missing");
    const payload = serializeManifests({
      manifests,
      shop: {
        slug: shop.slug,
        name: shop.name,
        timezone: shop.timezone,
        emergencyReference: shop.emergencyReference,
      },
      resolveBlockerText: (blocker) => blocker.code,
    });
    const afterDive = payload.manifests.find((entry) => entry.checkpoint === "after_dive_1");
    expect(afterDive?.crew.every((member) => member.rollCall?.state === "boarded")).toBe(true);
    // ISO string, not a Date: the snapshot is JSON before it is encrypted.
    expect(typeof afterDive?.crew[0]?.rollCall?.occurredAt).toBe("string");
    // Crew person ids now ride along (H-20260814-where-diveday-sit-between): they are the subject of a crew
    // roll-call write, and carrying them is what makes the crew half of the
    // head count recordable with the radio off. Deliberately added to the
    // payload's allow-list, which is the allow-list working rather than being
    // abandoned — a diver's age, minor status and birthday are still absent,
    // asserted directly in offline-manifests.test.ts.
    expect(afterDive?.crew.every((member) => typeof member.id === "string")).toBe(true);
    // Same function the offline view calls, same answer as the live page.
    expect(
      rollCallCompleteness({
        checkpoint: "after_dive_1",
        totalDivers: afterDive?.summary.totalDivers ?? 0,
        awaiting: 0,
        notBackAboard: 0,
        crew: afterDive?.crew ?? [],
      }).complete,
    ).toBe(
      manifests.find((entry) => entry.checkpoint === "after_dive_1")?.completeness.complete ??
        false,
    );
  });
});
