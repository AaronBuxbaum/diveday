import type { StaffPerson } from "@/db/trips/trips-crew-reads";

export function aStaffMember(person: Partial<StaffPerson> = {}, roles: string[] = ["instructor"]) {
  const row: StaffPerson = {
    id: "staff-1",
    fullName: "Dana Reyes",
    staffPhotoPath: null,
    spokenLanguages: [],
    crewPublicConsentAt: null,
    crewPublicName: null,
    ...person,
  };
  return { person: row, roles };
}
