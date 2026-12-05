/** water-today public contract: an area's public page of the morning's numbers and boats. */
export {
  type AreaCatalogSite,
  type AreaCrewReport,
  type AreaOpenBoat,
  catalogSitesIn,
  forecastHourFor,
  turnsOnDay,
} from "./rules";
export { LIVE_WATER_READERS, readWaterToday, type WaterReaders, type WaterToday } from "./store";
