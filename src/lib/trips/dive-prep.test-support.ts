import type { buildDivePrepChecklist, PrepDiver, RentalFit } from "./dive-prep";

export const names = (line?: { divers: { fullName: string }[] }) =>
  line?.divers.map((d) => d.fullName);

export const fullFit: RentalFit = {
  rentsBcd: true,
  rentsRegulator: true,
  rentsWetsuit: true,
  rentsMask: false,
  rentsFins: true,
  rentsWeights: true,
  rentsDiveComputer: false,
  rentsGopro: false,
  rentsDrysuit: false,
  rentsHood: false,
  rentsGloves: false,
  rentsTorch: false,
  rentsSmb: false,
  bcdSize: "M",
  wetsuitSize: "5mm M",
  drysuitSize: null,
  hoodSize: null,
  gloveSize: null,
  bootSize: "9",
  finSize: "M",
  weightPreference: "6 kg",
  divesDry: false,
};

export function diver(
  overrides: Partial<PrepDiver> & Pick<PrepDiver, "bookingId" | "fullName">,
): PrepDiver {
  return {
    personId: overrides.bookingId,
    fit: fullFit,
    wantsNitrox: false,
    hasVerifiedNitroxCard: false,
    lastDivedBand: null,
    participantType: "diver",
    ...overrides,
  };
}

export function lineFor(
  checklist: ReturnType<typeof buildDivePrepChecklist>,
  kind: string,
  size: string | null,
) {
  const line = checklist.lines.find((line) => line.kind === kind && line.size === size);
  return line && { ...line, divers: names(line) };
}
