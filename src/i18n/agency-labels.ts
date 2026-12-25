import type { CERTIFICATION_AGENCIES } from "@/lib/certifications/certification-options";
import type { StaffMessageKey } from "./staff-messages";

/** Each certification agency's name, as a key a server page and a Client Component can both word. */
export const AGENCY_KEYS = {
  padi: "divers.shared.agencies.padi",
  ssi: "divers.shared.agencies.ssi",
  naui: "divers.shared.agencies.naui",
  sdi: "divers.shared.agencies.sdi",
  tdi: "divers.shared.agencies.tdi",
  cmas: "divers.shared.agencies.cmas",
  raid: "divers.shared.agencies.raid",
  gue: "divers.shared.agencies.gue",
  bsac: "divers.shared.agencies.bsac",
  nss_cds: "divers.shared.agencies.nss_cds",
  nacd: "divers.shared.agencies.nacd",
  iantd: "divers.shared.agencies.iantd",
  other: "divers.shared.agencies.other",
} as const satisfies Record<(typeof CERTIFICATION_AGENCIES)[number], StaffMessageKey>;
