import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { getBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, fakeEmail } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import { callTripBlowout, getTripBlowout } from "./blowouts";
import {
  cancelFutureSeriesTrips,
  createTripSeries,
  getTripSeriesById,
  getTripSeriesSummary,
  getTripWithBooked,
  listStaff,
  reinstateTrip,
} from "./trips";
import { at, ownerId, seriesInput } from "./trips-series.test-support";

const ctx = fileScopedShopContext();

describe("recurring trip series (in-memory PGlite)", () => {
  describe("a run's divers are told, refunded and recorded, like a blow-out (2026-10-12)", () => {
    beforeEach(() => {
      vi.stubEnv("APP_HOST", "https://diveday.example");
    });

    async function bookedRun() {
      const { db, shop } = ctx;
      const now = at("2030-08-15T00:00:00.000Z");
      const result = await createTripSeries(
        db,
        seriesInput({ shopId: shop.id, title: "Saturday Wreck", endsOn: "2030-09-21" }),
      );
      if (!result) throw new Error("series not created");
      const [first, second] = result.trips;
      if (!first || !second) throw new Error("expected instances");
      const party = await createBookingParty(db, [
        {
          actor: "staff" as const,
          shopId: shop.id,
          tripId: first.id,
          fullName: "Ada Run",
          email: "ada.run@example.com",
        },
      ]);
      const party2 = await createBookingParty(db, [
        {
          actor: "staff" as const,
          shopId: shop.id,
          tripId: second.id,
          fullName: "Ben Run",
          email: "ben.run@example.com",
        },
      ]);
      if (!party.ok || !party2.ok) throw new Error("roster could not be booked");
      return {
        db,
        shop,
        now,
        result,
        paidBooking: party.bookings[0]?.bookingId,
        unpaidBooking: party2.bookings[0]?.bookingId,
      };
    }

    it("sends each booked diver one message that names the run, never the weather", async () => {
      const run = await bookedRun();
      const email = fakeEmail();
      const outcome = await cancelFutureSeriesTrips(run.db, {
        shopId: run.shop.id,
        seriesId: run.result.series.id,
        calledByPersonId: await ownerId(run.db, run.shop.id),
        now: run.now,
        provider: email.provider,
        checkout: fakeCheckout(),
      });
      expect(outcome).toMatchObject({ cancelled: 3, skipped: 0, divers: 2 });
      const sends = email.sent.filter((sent) => sent.kind === "trip_blowout");
      expect(sends.map((sent) => sent.to).sort()).toEqual([
        "ada.run@example.com",
        "ben.run@example.com",
      ]);
      for (const sent of sends) {
        if (sent.kind !== "trip_blowout") continue;
        expect(sent.cause).toBe("run_ended");
        // Nobody is offered another date of the run being cancelled.
        for (const alternative of sent.alternatives) {
          for (const trip of run.result.trips) {
            expect(alternative.bookingUrl).not.toContain(trip.id);
          }
        }
      }
      // Each date keeps a cascade record staff can work, marked as a run that stopped.
      const record = await getTripBlowout(run.db, run.shop.id, run.result.trips[0]?.id);
      expect(record?.cause).toBe("run_ended");
      expect(record?.divers).toHaveLength(1);
    });

    it("refunds a card-paid seat by itself and leaves an unpaid one with nothing to move", async () => {
      const run = await bookedRun();
      await upsertShopStripeAccount(run.db, run.shop.id, "acct_series_cancel");
      await setShopStripeAccountStatus(run.db, "acct_series_cancel", {
        chargesEnabled: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
      });
      await setBookingPayment(run.db, {
        shopId: run.shop.id,
        bookingId: run.paidBooking,
        status: "paid",
        amountCents: 15_000,
        currency: "usd",
        provider: "stripe",
        providerRef: "cs_series_paid",
      });
      const summary = await getTripSeriesSummary(
        run.db,
        run.shop.id,
        run.result.trips[0]?.id,
        run.now,
      );
      // The confirm counts who it reaches, and who has paid, before the tap.
      expect(summary?.futureBookedCount).toBe(2);
      expect(summary?.futurePaidCount).toBe(1);

      const email = fakeEmail();
      await cancelFutureSeriesTrips(run.db, {
        shopId: run.shop.id,
        seriesId: run.result.series.id,
        calledByPersonId: await ownerId(run.db, run.shop.id),
        now: run.now,
        provider: email.provider,
        checkout: fakeCheckout(),
      });
      const stories = new Map(
        email.sent.flatMap((sent) =>
          sent.kind === "trip_blowout" ? [[sent.to, sent.paymentStory] as const] : [],
        ),
      );
      expect(stories.get("ada.run@example.com")).toBe("refunded");
      expect(stories.get("ben.run@example.com")).toBe("none");
      expect((await getBookingPayment(run.db, run.shop.id, run.paidBooking))?.status).toBe(
        "refunded",
      );
    });

    /** The first date blown out for weather, then put back on the board. */
    async function blownOutAndReinstated(run: Awaited<ReturnType<typeof bookedRun>>) {
      const first = run.result.trips[0];
      if (!first) throw new Error("expected a first date");
      const blown = await callTripBlowout(run.db, {
        shopId: run.shop.id,
        tripId: first.id,
        calledByPersonId: await ownerId(run.db, run.shop.id),
        now: run.now,
        provider: fakeEmail().provider,
        checkout: fakeCheckout(),
      });
      expect(blown.ok).toBe(true);
      await reinstateTrip(run.db, { shopId: run.shop.id, tripId: first.id, actorPersonId: null });
      return first;
    }
    // Review 1b: a reinstated date the run cancel calls off again
    // is cancelled because the run ended, not because of the old weather.
    it("tells a diver on a reinstated date that the run ended, not the old weather", async () => {
      const run = await bookedRun();
      const first = await blownOutAndReinstated(run);
      const party = await createBookingParty(run.db, [
        {
          actor: "staff" as const,
          shopId: run.shop.id,
          tripId: first.id,
          fullName: "Cy Back",
          email: "cy.back@example.com",
        },
      ]);
      if (!party.ok) throw new Error("could not book the reinstated date");
      const email = fakeEmail();
      await cancelFutureSeriesTrips(run.db, {
        shopId: run.shop.id,
        seriesId: run.result.series.id,
        calledByPersonId: await ownerId(run.db, run.shop.id),
        now: run.now,
        provider: email.provider,
        checkout: fakeCheckout(),
      });
      const told = email.sent.find(
        (sent) => sent.kind === "trip_blowout" && sent.to === "cy.back@example.com",
      );
      expect(told?.kind === "trip_blowout" && told.cause).toBe("run_ended");
      expect((await getTripBlowout(run.db, run.shop.id, first.id))?.cause).toBe("run_ended");
    });

    // Security D2: an earlier blow-out record must not let the run
    // cancel call off a reinstated date whose boarding has begun.
    it("leaves a reinstated date with boarding begun on the board, counted as skipped", async () => {
      const run = await bookedRun();
      const first = await blownOutAndReinstated(run);
      const [staff] = await listStaff(run.db, run.shop.id);
      if (!staff) throw new Error("seed staff missing");
      await seedRollCallEvidence(run.db, {
        shopId: run.shop.id,
        tripId: first.id,
        bookingId: run.paidBooking,
        recordedByPersonId: staff.person.id,
        status: "boarded",
        checkpoint: "departure",
        occurredAt: run.now,
      });
      const outcome = await cancelFutureSeriesTrips(run.db, {
        shopId: run.shop.id,
        seriesId: run.result.series.id,
        calledByPersonId: await ownerId(run.db, run.shop.id),
        now: run.now,
        provider: fakeEmail().provider,
        checkout: fakeCheckout(),
      });
      expect(outcome?.skipped).toBe(1);
      expect((await getTripWithBooked(run.db, run.shop.id, first.id))?.status).toBe("scheduled");
    });

    it("touches nothing of another shop's: a foreign series id cancels no date anywhere", async () => {
      const run = await bookedRun();
      const email = fakeEmail();
      const outcome = await cancelFutureSeriesTrips(run.db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        seriesId: run.result.series.id,
        calledByPersonId: await ownerId(run.db, run.shop.id),
        now: run.now,
        provider: email.provider,
        checkout: fakeCheckout(),
      });
      expect(outcome).toBeNull();
      expect(email.sent).toHaveLength(0);
      for (const trip of run.result.trips) {
        expect((await getTripWithBooked(run.db, run.shop.id, trip.id))?.status).toBe("scheduled");
      }
      expect((await getTripSeriesById(run.db, run.shop.id, run.result.series.id))?.endsOn).toBe(
        "2030-09-21",
      );
    });
  });
});
