import { unstable_rethrow } from "next/navigation";
import { useState } from "react";
import { useHydrated } from "@/components/use-hydrated";
import type { TripCrewChange } from "@/db/trips/trips";
import type { TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import type { StaffList } from "./types";

/**
 * **This departure's crew as the panel holds it**, and the three writes that change it: assign, set
 * the job on this sailing, unassign.
 */
export function useCrewRoster({
  tripId,
  staff,
  crewIds,
  crewRoles,
  updateCrewAction,
}: {
  tripId: string;
  staff: StaffList;
  crewIds: string[];
  crewRoles: Record<string, TripCrewRole | null>;
  updateCrewAction: (crew: {
    tripId: string;
    change: TripCrewChange;
  }) => Promise<{ ok: boolean; refusal?: "crew_clash" | "refused" }>;
}) {
  const availableStaff = staff.map((entry) => ({
    id: entry.person.id,
    fullName: entry.person.fullName,
    photoUrl: entry.person.staffPhotoPath,
    roles: entry.roles,
  }));
  const crew = availableStaff.filter((entry) => crewIds.includes(entry.id));
  /** The refusal on screen, with the person it was about — `null` when the last write stood. */
  const [assignRefusal, setAssignRefusal] = useState<{
    code: "crew_clash" | "refused";
    name: string;
  } | null>(null);
  const hydrated = useHydrated();

  const handleAssign = async (personId: string) => {
    const person = availableStaff.find((entry) => entry.id === personId);
    if (!person || crewIds.includes(personId)) return;
    setAssignRefusal(null);
    try {
      const res = await updateCrewAction({ tripId, change: { personId, operation: "assign" } });
      if (!res.ok) {
        // **The refusal says which refusal it was**. A crew clash is the one reason here whose fix
        // is not "tap it again": this person is on another boat at these very hours, which is the
        // same impossibility the rows above report for a departure already standing in it.
        setAssignRefusal({
          code: res.refusal === "crew_clash" ? "crew_clash" : "refused",
          name: person.fullName,
        });
      }
    } catch (error) {
      // **The refusal is not a failure.** `updateTripCrewAction` opens with `requireShopSurface`,
      // whose contract is that *every* refusal throws — a cross-shop slug is `notFound()`, a failed
      // permission gate is `redirect()` — and those sentinels reach this catch on the client too.
      unstable_rethrow(error);
      setAssignRefusal({ code: "refused", name: person.fullName });
    }
  };

  /** Set (or clear) the job this person is doing on **this** sailing. */
  const handleRole = async (personId: string, tripRole: TripCrewRole | null) => {
    const name = crew.find((entry) => entry.id === personId)?.fullName ?? "";
    setAssignRefusal(null);
    try {
      const res = await updateCrewAction({
        tripId,
        change: { personId, operation: "assign", tripRole },
      });
      if (!res.ok) {
        // A role change is an `assign` on the same mutation, so it meets the same conflict check —
        // which means somebody already standing in a clash cannot have their job on this sailing
        // set until it is resolved.
        setAssignRefusal({ code: res.refusal === "crew_clash" ? "crew_clash" : "refused", name });
      }
    } catch (error) {
      // The refusal is not a failure — see the catch above.
      unstable_rethrow(error);
      setAssignRefusal({ code: "refused", name });
    }
  };

  const handleUnassign = async (personId: string) => {
    const name = crew.find((entry) => entry.id === personId)?.fullName ?? "";
    setAssignRefusal(null);
    try {
      const res = await updateCrewAction({ tripId, change: { personId, operation: "unassign" } });
      if (!res.ok) {
        // Taking somebody off a boat cannot clash with anything — the write runs no conflict check
        // on an unassign — so this one keeps the general sentence whatever the outcome carries.
        setAssignRefusal({ code: "refused", name });
      }
    } catch (error) {
      // The refusal is not a failure — see the catch above.
      unstable_rethrow(error);
      setAssignRefusal({ code: "refused", name });
    }
  };

  return {
    availableStaff,
    crew,
    roles: crewRoles,
    assignRefusal,
    hydrated,
    handleAssign,
    handleRole,
    handleUnassign,
  };
}
