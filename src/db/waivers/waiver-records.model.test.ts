import { and, eq, isNull } from "drizzle-orm";
import { expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import { waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { walkAndChart } from "@/test/model-walk";
import {
  clearAnswers,
  medicalReferralAnswers,
  now,
  recordMedicalEvaluationForShop,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { threadWaiverKey } from "./waiver-doors";
import { completeWaiver } from "./waivers-completion";
import { recordInPersonWaiver } from "./waivers-in-person";
import { retireMedicalRefusal } from "./waivers-medical";
import { issueWaiverRequest } from "./waivers-requests";

const waiverContext = waiverContextFor(fileScopedShopContext());

const WAIVER_BLOCKERS = new Set([
  "waiver_not_sent",
  "waiver_pending",
  "waiver_lapsed",
  "waiver_runs_out",
  "medical_review",
  "medical_not_cleared",
  "waiver_seal_failed",
  "guardian_signature_missing",
]);

const WORRYING_SHOP_ANSWERS = { demodives01: "0", demoinsure1: "no" };

type Live = "none" | "pending" | "signed" | "referral" | "cleared" | "declined";

type State = { live: Live; records: number; refusalStands: boolean };

type Step =
  | { kind: "send" | "clear" | "decline" | "desk" | "retireRefusal" }
  | { kind: "sign"; answers: "clear" | "referral"; shopAnswers: boolean };

type Seat = { shopId: string; bookingId: string; personId: string; staffId: string; name: string };

function enabledSteps(): Step[] {
  return [
    { kind: "send" },
    { kind: "sign", answers: "clear", shopAnswers: false },
    { kind: "sign", answers: "clear", shopAnswers: true },
    { kind: "sign", answers: "referral", shopAnswers: false },
    { kind: "sign", answers: "referral", shopAnswers: true },
    { kind: "clear" },
    { kind: "decline" },
    { kind: "desk" },
    { kind: "retireRefusal" },
  ];
}

function modelStep(state: State, step: Step): State {
  const { live } = state;
  switch (step.kind) {
    case "send":
      return live === "none" ? { ...state, live: "pending", records: state.records + 1 } : state;
    case "sign":
      if (live !== "pending") return state;
      return step.answers === "clear"
        ? { ...state, live: "signed", refusalStands: false }
        : { ...state, live: "referral" };
    case "clear":
      return live === "referral" ? { ...state, live: "cleared" } : state;
    case "decline":
      return live === "referral" ? { ...state, live: "declined", refusalStands: true } : state;
    case "retireRefusal":
      return live === "declined" ? { ...state, live: "none" } : state;
    case "desk":
      if (live !== "none" && live !== "pending" && live !== "declined") return state;
      return {
        live: "signed",
        records: state.records + 1,
        refusalStands: false,
      };
  }
}

function expectedDeskOutcome(live: Live) {
  return { ok: true, alreadySigned: live !== "none" && live !== "pending" && live !== "declined" };
}

function expectedBlockers({ live, refusalStands }: State): string[] {
  if (refusalStands && (live === "none" || live === "pending")) return ["medical_not_cleared"];
  switch (live) {
    case "none":
      return ["waiver_not_sent"];
    case "pending":
      return ["waiver_pending"];
    case "referral":
      return ["medical_review"];
    case "declined":
      return ["medical_not_cleared"];
    case "cleared":
    case "signed":
      return [];
  }
}

async function liveOf(db: AppDb, seat: Seat): Promise<Omit<State, "refusalStands">> {
  const rows = await db
    .select()
    .from(waiverRecords)
    .where(and(eq(waiverRecords.shopId, seat.shopId), eq(waiverRecords.bookingId, seat.bookingId)));
  const live = rows.filter((row) => row.supersededAt === null);
  expect(live.length, "a seat holds at most one live release").toBeLessThanOrEqual(1);
  const [record] = live;
  for (const row of rows) {
    if (row.status === "completed") expect(row.medicalReviewRequired).toBe(false);
  }
  if (!record) return { live: "none", records: rows.length };
  if (record.status === "pending") return { live: "pending", records: rows.length };
  if (record.status === "completed") return { live: "signed", records: rows.length };
  if (record.medicalClearedAt) return { live: "cleared", records: rows.length };
  if (record.medicalClearanceDeclinedAt) return { live: "declined", records: rows.length };
  return { live: "referral", records: rows.length };
}

async function liveRecordId(db: AppDb, seat: Seat) {
  const [row] = await db
    .select({ id: waiverRecords.id, shopAnswers: waiverRecords.shopAnswers })
    .from(waiverRecords)
    .where(and(eq(waiverRecords.bookingId, seat.bookingId), isNull(waiverRecords.supersededAt)));
  return row;
}

async function realStep(db: AppDb, seat: Seat, step: Step, at: Date) {
  switch (step.kind) {
    case "send":
      return issueWaiverRequest(db, {
        shopId: seat.shopId,
        bookingId: seat.bookingId,
        actorPersonId: seat.staffId,
        now: at,
      });
    case "sign": {
      const key = await threadWaiverKey(db, { shopId: seat.shopId, bookingId: seat.bookingId });
      if (!key) return { ok: false, reason: "no_live_link" };
      return completeWaiver(db, key, {
        signerName: seat.name,
        agreed: true,
        medicalAnswers: step.answers === "clear" ? clearAnswers : medicalReferralAnswers,
        shopAnswers: step.shopAnswers ? WORRYING_SHOP_ANSWERS : undefined,
        now: at,
      });
    }
    case "clear":
    case "decline":
      return recordMedicalEvaluationForShop(db, {
        outcome: step.kind === "clear" ? "cleared" : "not_cleared",
        shopId: seat.shopId,
        personId: seat.personId,
        recordedByPersonId: seat.staffId,
        evaluatedOn: "2026-07-18",
        physicianName: "Dr. Model",
        now: at,
      });
    case "retireRefusal":
      return retireMedicalRefusal(db, {
        shopId: seat.shopId,
        bookingId: seat.bookingId,
        actorPersonId: seat.staffId,
        now: at,
      });
    case "desk":
      return recordInPersonWaiver(db, {
        shopId: seat.shopId,
        subject: { bookingId: seat.bookingId },
        recordedByPersonId: seat.staffId,
        medicalAttested: true,
        now: at,
      });
  }
}

it("keeps one live release per seat, never completes a referral, and readiness reads the release", async () => {
  const { db, shop, booking, person } = await waiverContext();
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("demo staff missing");
  const seat: Seat = {
    shopId: shop.id,
    bookingId: booking.id,
    personId: booking.personId,
    staffId: staff.person.id,
    name: person.fullName,
  };
  const start: State = { ...(await liveOf(db, seat)), refusalStands: false };
  expect(start.live).toBe("none");

  const { chart: _drawn, ...walk } = await walkAndChart<State, Step, number>(
    {
      db,
      start,
      startReal: 0,
      maxDepth: 8,
      steps: enabledSteps,
      take: async (inside, { state, real: tick }, step) => {
        const at = new Date(now.getTime() + (tick + 1) * 60_000);
        const before = await liveRecordId(inside, seat);
        const outcome = await realStep(inside, seat, step, at);
        const context = JSON.stringify({ state, step, outcome });
        const expected = modelStep(state, step);
        const after = { ...(await liveOf(inside, seat)), refusalStands: expected.refusalStands };
        expect(after, context).toEqual(expected);
        const readiness = await getBookingReadiness(inside, seat.shopId, seat.bookingId);
        const blockers = (readiness?.blockers ?? [])
          .map((blocker) => blocker.code)
          .filter((code) => WAIVER_BLOCKERS.has(code));
        expect(blockers.sort(), context).toEqual(expectedBlockers(after));
        if (step.kind === "desk") {
          expect(outcome, context).toMatchObject(expectedDeskOutcome(state.live));
        }
        if (step.kind === "sign" && step.shopAnswers && state.live === "pending") {
          const signed = await liveRecordId(inside, seat);
          expect(signed?.id, context).toBe(before?.id);
          expect(signed?.shopAnswers?.length, context).toBeGreaterThan(0);
        }
        return {
          accepted: JSON.stringify(after) !== JSON.stringify(state),
          state: after,
          real: tick + 1,
        };
      },
    },
    {
      name: "waiver-records",
      state: ({ live, refusalStands }) => (refusalStands ? `${live}, refusal stands` : live),
      step: (step) => (step.kind === "sign" ? `sign ${step.answers}` : step.kind),
    },
  );
  expect(walk).toMatchInlineSnapshot(`
    {
      "refused": 113,
      "states": 14,
      "steps": 135,
    }
  `);
});
