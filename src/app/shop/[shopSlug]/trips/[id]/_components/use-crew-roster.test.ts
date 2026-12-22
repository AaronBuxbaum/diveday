// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { aStaffMember } from "@/test/staff-member";
import type { StaffList } from "./types";
import { useCrewRoster } from "./use-crew-roster";

afterEach(cleanup);

const staff: StaffList = [
  aStaffMember({ id: "dana", fullName: "Dana Reef" }, ["divemaster"]),
  aStaffMember({ id: "omar", fullName: "Omar Keel", staffPhotoPath: "/omar.webp" }, ["captain"]),
];
const crewRoles = { dana: null };
const crewOfDana = ["dana"];

function roster(
  updateCrewAction: Parameters<typeof useCrewRoster>[0]["updateCrewAction"],
  crewIds: string[] = crewOfDana,
) {
  return renderHook(
    (props: { crewIds: string[] }) =>
      useCrewRoster({
        tripId: "trip-1",
        staff,
        crewIds: props.crewIds,
        crewRoles,
        updateCrewAction,
      }),
    { initialProps: { crewIds } },
  );
}

describe("useCrewRoster", () => {
  it("writes an assignment and draws the crew the server hands back", async () => {
    const write = vi.fn(async () => ({ ok: true }));
    const { result, rerender } = roster(write);
    await act(async () => result.current.handleAssign("omar"));
    expect(write).toHaveBeenCalledWith({
      tripId: "trip-1",
      change: { personId: "omar", operation: "assign" },
    });
    expect(result.current.crew.map((entry) => entry.id)).toEqual(["dana"]);
    rerender({ crewIds: ["dana", "omar"] });
    expect(result.current.crew.find((entry) => entry.id === "omar")?.photoUrl).toBe("/omar.webp");
    expect(result.current.assignRefusal).toBeNull();
  });

  it("names a crew clash as its own refusal and keeps the crew as it was", async () => {
    const { result } = roster(async () => ({ ok: false, refusal: "crew_clash" as const }));
    await act(async () => result.current.handleAssign("omar"));
    expect(result.current.crew.map((entry) => entry.id)).toEqual(["dana"]);
    expect(result.current.assignRefusal).toEqual({ code: "crew_clash", name: "Omar Keel" });
  });

  it("reads a write that throws as the general refusal", async () => {
    const { result } = roster(async () => {
      throw new Error("offline");
    });
    await act(async () => result.current.handleAssign("omar"));
    expect(result.current.assignRefusal).toEqual({ code: "refused", name: "Omar Keel" });
  });

  it("does not write for someone already on the crew", async () => {
    const write = vi.fn(async () => ({ ok: true }));
    const { result } = roster(write);
    await act(async () => result.current.handleAssign("dana"));
    expect(write).not.toHaveBeenCalled();
  });

  it("writes a job on this sailing and shows the server's job until it changes", async () => {
    const write = vi.fn(async () => ({ ok: true }));
    const { result } = roster(write);
    await act(async () => result.current.handleRole("dana", "divemaster"));
    expect(write).toHaveBeenCalledWith({
      tripId: "trip-1",
      change: {
        personId: "dana",
        operation: "assign",
        tripRole: "divemaster",
      },
    });
    expect(result.current.roles.dana).toBeNull();
  });

  it("keeps an unassign's refusal general, whatever the outcome carries", async () => {
    const { result } = roster(async () => ({ ok: false, refusal: "crew_clash" as const }));
    await act(async () => result.current.handleUnassign("dana"));
    expect(result.current.crew.map((entry) => entry.id)).toEqual(["dana"]);
    expect(result.current.assignRefusal).toEqual({ code: "refused", name: "Dana Reef" });
  });

  it("takes a person off once the server's crew no longer names them", async () => {
    const { result, rerender } = roster(async () => ({ ok: true }));
    await act(async () => result.current.handleUnassign("dana"));
    expect(result.current.assignRefusal).toBeNull();
    rerender({ crewIds: [] });
    expect(result.current.crew).toEqual([]);
  });
});
