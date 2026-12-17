"use server";
import { z } from "zod";
import { setShopDiversPerDivemaster } from "@/db/shop-setup/shops";
import {
  DEFAULT_DIVERS_PER_DIVEMASTER,
  MAX_DIVERS_PER_DIVEMASTER,
  MIN_DIVERS_PER_DIVEMASTER,
} from "@/features/crew-and-boats/divemaster-ratio";
import { checkbox, formValue } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { SETTINGS_GATE } from "./action-gates";

const crewScheduleForm = z.object({
  diversPerDivemaster: formValue(),
  timeOffApproval: checkbox(),
});

/**
 * Saves the divemaster target the crew schedule's nudges read
 * (`src/features/crew-and-boats/crew-schedule.ts`).
 */
export const saveCrewScheduleAction = defineAction({
  gate: [SETTINGS_GATE],
  input: crewScheduleForm,
  async run({ db, shopId, path }, form) {
    const settings = path("settings");
    const diversPerDivemaster = parseDiversPerDivemaster(form.diversPerDivemaster);
    if (diversPerDivemaster === "invalid") {
      return land(settings, "crew-schedule-ratio-invalid", { extra: { form: "crewSchedule" } });
    }
    await setShopDiversPerDivemaster(db, shopId, diversPerDivemaster, form.timeOffApproval);
    return land(settings, "crew-schedule-saved", { extra: { saved: "crewSchedule" } });
  },
});

/**
 * Blank falls back to the default rather than storing nothing: every suggestion needs a number, and
 * the column is not null.
 */
function parseDiversPerDivemaster(raw: FormDataEntryValue | null): number | "invalid" {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return DEFAULT_DIVERS_PER_DIVEMASTER;
  const ratio = Number(text);
  if (
    !Number.isInteger(ratio) ||
    ratio < MIN_DIVERS_PER_DIVEMASTER ||
    ratio > MAX_DIVERS_PER_DIVEMASTER
  ) {
    return "invalid";
  }
  return ratio;
}
