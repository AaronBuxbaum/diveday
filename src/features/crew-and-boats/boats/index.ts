/** boats public contract. Internals are imported only within this module. */

export { maxConcurrentTrips, overlappingBoatIds } from "./rules";
export type { Boat, BoatPapersInput } from "./store";
export {
  countBoatsWithoutRadioIdentity,
  countDeparturesByBoat,
  createBoat,
  deleteBoat,
  departureVessels,
  editBoatWithinCertificate,
  getBoatById,
  getBoatForHistory,
  listBoats,
  listBoatsForHistory,
  replaceBoatPhoto,
} from "./store";
