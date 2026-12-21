import { describe, expect, it } from "vitest";
import {
  type DaySpine,
  type DayStation,
  diverBlockerAction,
  type TodayAction,
} from "@/features/day/today";
import { staffTranslator } from "@/i18n/staff-messages";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { aDayStation } from "@/test/day-spine";
import { agencyCheckCardsAhead } from "./TodayAgencyCheck";

const now = new Date("2026-12-04T08:00:00Z");

function card(id: string, firstName: string): AgencyCheckableCard {
  return {
    certificationId: id,
    personId: `p-${id}`,
    fullName: `${firstName} Ortiz`,
    agency: "naui",
    query: {
      agency: "naui",
      firstName,
      lastName: "Ortiz",
      birthDate: "1990-04-12",
      cardNumber: null,
    },
  };
}

const lena = card("a", "Lena");
const mara = card("b", "Mara");
const ivo = card("c", "Ivo");
const teo = card("d", "Teo");

function row(at: string, pending: AgencyCheckableCard, aboard = false): TodayAction {
  const action = diverBlockerAction(
    {
      bookingId: `${pending.personId}-${at}`,
      personId: pending.personId,
      fullName: pending.fullName,
      tripId: `trip-${at}`,
      tripTitle: "Two-Tank Reef · 8:00 AM",
      startsAt: new Date(at),
      blockers: [{ code: "certification_pending" }],
      aboard,
    },
    "reef-divers",
    now,
    staffTranslator("en-US"),
  );
  if (!action) throw new Error("a pending card raised no row");
  return { ...action, agencyCheck: { personId: pending.personId, cards: [pending] } };
}

function station(at: string, pending: AgencyCheckableCard): DayStation {
  return aDayStation({
    tripId: `trip-${at}`,
    startsAt: new Date(at),
    booked: 1,
    blocked: 1,
    rows: [row(at, pending)],
  });
}

/** extension-certs-18: Today's "Check all" reaches the next three days' pending cards, each once. */
describe("agencyCheckCardsAhead", () => {
  it("gathers the next three days' cards, earliest first, each once, and nothing later", () => {
    const spine: DaySpine = {
      stations: [station("2026-12-04T14:00:00Z", mara)],
      desk: [row("2026-12-04T05:00:00Z", lena, true), row("2026-12-04T06:00:00Z", mara, true)],
      tomorrow: {
        stations: [station("2026-12-05T09:00:00Z", ivo)],
        jobs: 1,
      },
      week: { jobs: 1, rows: [row("2026-12-09T09:00:00Z", teo)] },
      handledHelp: [],
    };
    expect(agencyCheckCardsAhead(spine, now).map((each) => each.certificationId)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});
