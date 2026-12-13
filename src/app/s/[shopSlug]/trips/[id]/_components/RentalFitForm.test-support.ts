import type { DiverRentalFit } from "@/db/gear/rental-fit";
import type { RentalPricing } from "@/lib/gear/rentals";

export const emptyFit: DiverRentalFit = {
  rentsBcd: false,
  bcdSize: null,
  rentsRegulator: false,
  rentsWetsuit: false,
  wetsuitSize: null,
  drysuitSize: null,
  hoodSize: null,
  gloveSize: null,
  bootSize: null,
  rentsMask: false,
  rentsFins: false,
  finSize: null,
  rentsWeights: false,
  weightPreference: null,
  divesDry: false,
  rentsDiveComputer: false,
  rentsGopro: false,
  rentsDrysuit: false,
  rentsHood: false,
  rentsGloves: false,
  rentsTorch: false,
  rentsSmb: false,
  note: null,
  fitStatedAt: new Date("2026-07-21T13:30:00.000Z"),
};
export const defaultPricing: RentalPricing = {
  setCents: 5000,
  perItemCents: {
    bcd: 1500,
    regulator: 1500,
    wetsuit: 1500,
    fins: 1000,
    weights: 500,
    dive_computer: 1000,
    gopro: 2000,
  },
  nitroxCents: 1000,
};
