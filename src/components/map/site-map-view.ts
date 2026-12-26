import type { Map as LeafletMap, Marker as LeafletMarker } from "leaflet";
import { clearMapViewport, writeMapViewport } from "./map-viewport-storage";

export type FittedOverview = {
  map: LeafletMap;
  coordinates: string;
  center: ReturnType<LeafletMap["getCenter"]>;
  zoom: number;
};

export function viewArea(map: LeafletMap) {
  const bounds = map.getBounds();
  return {
    south: bounds.getSouth(),
    west: bounds.getWest(),
    north: bounds.getNorth(),
    east: bounds.getEast(),
  };
}

/**
 * Keep the reader's camera for the next visit in this tab, never the map's own
 * overview fit: a fit kept at one width came back at another (a desktop's zoom
 * on a phone) and, being "restored", was never fitted again, so most of the
 * shop's sites sat outside it. An untouched overview clears what an earlier
 * camera left, so the next visit fits its own container.
 */
export function persistMapView(
  map: LeafletMap,
  key: string,
  lastFit: { current: FittedOverview | null },
  restoredView: { current: boolean },
) {
  const overview = lastFit.current;
  // A map left before it has fitted holds only its default camera, which nobody
  // chose; kept, it would come back "restored", never be fitted, and show the
  // few sites near that default. Only a restored camera has no overview to match.
  if (!overview && !restoredView.current) return;
  if (showsOverview(map, overview)) {
    clearMapViewport(key);
    return;
  }
  const position = map.getCenter();
  writeMapViewport(key, {
    latitude: position.lat,
    longitude: position.lng,
    zoom: map.getZoom(),
  });
}

export function keepOverviewFitted(
  map: LeafletMap,
  {
    coordinates,
    zoom,
    lastFit,
    markers,
    onFitted,
  }: {
    coordinates: [number, number][];
    zoom: number;
    lastFit: { current: FittedOverview | null };
    markers: ReadonlyMap<string, LeafletMarker>;
    onFitted: (() => void) | undefined;
  },
) {
  const coordinateKey = coordinates
    .map(([latitude, longitude]) => `${String(latitude)},${String(longitude)}`)
    .join(";");
  const fitOverview = () => {
    const [onlySite] = coordinates;
    if (onlySite && coordinates.length === 1) {
      map.setView(onlySite, Math.min(map.getZoom(), zoom), { animate: false });
    } else {
      map.fitBounds(coordinates, { padding: [68, 68], animate: false });
    }
    lastFit.current = {
      map,
      coordinates: coordinateKey,
      center: map.getCenter(),
      zoom: map.getZoom(),
    };
    onFitted?.();
  };
  if (lastFit.current?.map !== map || lastFit.current.coordinates !== coordinateKey) fitOverview();

  const resize = () => {
    // Preserve a user's pan/zoom, and let the open popup's own update pan it.
    if (!showsOverview(map, lastFit.current)) return;
    if (Array.from(markers.values()).some((marker) => marker.isPopupOpen())) return;
    fitOverview();
  };
  map.on("resize", resize);
  return () => {
    map.off("resize", resize);
  };
}

/** Whether the map still shows the overview it last fitted, untouched by the reader. */
export function showsOverview(map: LeafletMap, overview: FittedOverview | null): boolean {
  if (!overview || overview.map !== map || map.getZoom() !== overview.zoom) return false;
  // Leaflet rounds container centers to pixels during invalidateSize.
  const drift = map
    .project(map.getCenter(), overview.zoom)
    .distanceTo(map.project(overview.center, overview.zoom));
  return drift <= 1;
}
