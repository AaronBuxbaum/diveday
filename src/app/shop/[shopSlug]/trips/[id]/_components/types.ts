import type {
  getTripRequirements,
  getTripSiteRequirement,
  listTripReadiness,
} from "@/db/boarding/readiness";
import type { DepartureInterestRow } from "@/db/bookings/interests";
import type { listDiveSites } from "@/db/sites/dive-sites";
import type { getTripRoster, getTripWithBooked, listStaff, listTripDives } from "@/db/trips/trips";
import type { listTripWaiverStatuses } from "@/db/waivers/waivers";
import type { RentalFit } from "@/lib/trips/dive-prep";

export type Trip = NonNullable<Awaited<ReturnType<typeof getTripWithBooked>>>;
export type RosterEntry = Awaited<ReturnType<typeof getTripRoster>>[number];
export type Waitlist = DepartureInterestRow[];
export type StaffList = Awaited<ReturnType<typeof listStaff>>;
export type TripDiveList = Awaited<ReturnType<typeof listTripDives>>;
export type DiveSiteList = Awaited<ReturnType<typeof listDiveSites>>;
/** The seat's release; seal state and guardian prefetch facts stay in the server reader. */
export type WaiverRow = Omit<
  Awaited<ReturnType<typeof listTripWaiverStatuses>>[number],
  "personSealFailed" | "minorDeclaredSeats"
>;
export type ReadinessRow = Awaited<ReturnType<typeof listTripReadiness>>[number];
export type Requirement = Awaited<ReturnType<typeof getTripRequirements>>;
export type SiteRequirement = Awaited<ReturnType<typeof getTripSiteRequirement>>;
export type RentalFitByBooking = Map<string, RentalFit | null>;

/** A diver's nitrox request, alongside whether their card actually clears it. */
export type NitroxByBooking = Map<string, { requested: boolean; approved: boolean }>;
export type ReadinessByBooking = Map<string, ReadinessRow>;
export type WaiverByBooking = Map<string, WaiverRow>;
