"use client";

import type { Map as LeafletMap, Marker as LeafletMarker } from "leaflet";
import { useEffect, useMemo, useRef, useState } from "react";
import { readMapViewport } from "./map-viewport-storage";
import { createInteractiveMap } from "./modifier-wheel-map";
import { mountMarkers } from "./site-map-layer";
import { selectMapPin } from "./site-map-markers";
import {
  type FittedOverview,
  keepOverviewFitted,
  persistMapView,
  showsOverview,
} from "./site-map-view";

export type MapPin = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  subtitle?: string | null;
  details?: string[];
  description?: string | null;
  href?: string;
  hrefLabel?: string;
  tone?: "primary" | "warning" | "default";
};

export type MapPinDetails = Pick<MapPin, "details" | "description">;

export type ShopAnchor = {
  latitude: number;
  longitude: number;
  name?: string;
};

export type SiteMapProps = {
  center: { latitude: number; longitude: number };
  zoom?: number;
  shopAnchor?: ShopAnchor | null;
  pins: MapPin[];
  loadPinDetails?: (id: string) => Promise<MapPinDetails | null>;
  // copy-type-ok: there when the rule was set
  pinDetailsWords?: { loading: string; unavailable: string };
  selectedPinId?: string | null;
  onSelectPin?: (id: string | null) => void;
  className?: string;
  shopLabel?: string;
  clusterLabel: string;
  viewportStorageKey?: string;
  /**
   * Called after the map settles on a new view, with the rectangle it shows
   * (south, west, north, east). For a list that follows the map.
   */
  onViewChange?: (area: { south: number; west: number; north: number; east: number }) => void;
};

export default function SiteMap({
  center,
  zoom = 11,
  shopAnchor,
  pins,
  loadPinDetails,
  pinDetailsWords,
  selectedPinId,
  onSelectPin,
  className = "h-full w-full",
  shopLabel = "Dive shop",
  clusterLabel,
  viewportStorageKey,
  onViewChange,
}: SiteMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const [mapInstance, setMapInstance] = useState<LeafletMap | null>(null);
  const markersRef = useRef<Map<string, LeafletMarker>>(new Map());
  const lastFitRef = useRef<FittedOverview | null>(null);
  const restoredViewRef = useRef(false);
  const [activePinId, setActivePinId] = useState(selectedPinId ?? null);
  const activePinIdRef = useRef(selectedPinId ?? null);
  useEffect(() => {
    activePinIdRef.current = selectedPinId ?? null;
    setActivePinId(selectedPinId ?? null);
  }, [selectedPinId]);
  const allCoordinates = useMemo(() => {
    const coordinates: [number, number][] = [];
    if (shopAnchor) coordinates.push([shopAnchor.latitude, shopAnchor.longitude]);
    coordinates.push(...pins.map((pin): [number, number] => [pin.latitude, pin.longitude]));
    return coordinates;
  }, [pins, shopAnchor]);

  // Initialize Leaflet once the client component has mounted.
  useEffect(() => {
    if (!containerRef.current) return;
    let isCancelled = false;

    void import("leaflet").then((L) => {
      if (isCancelled || !containerRef.current) return;
      if (mapRef.current) return;

      const savedView = viewportStorageKey ? readMapViewport(viewportStorageKey) : null;
      restoredViewRef.current = savedView !== null;
      const map = createInteractiveMap(L, containerRef.current, {
        center: savedView
          ? [savedView.latitude, savedView.longitude]
          : [center.latitude, center.longitude],
        zoom: savedView?.zoom ?? zoom,
        zoomControl: true,
        holdsCenter: () =>
          !Array.from(markersRef.current.values()).some((marker) => marker.isPopupOpen()) &&
          !showsOverview(map, lastFitRef.current),
      });

      // The shop sits over the sites' pins and under every card: a site's
      // hover label and its open card (tooltips 650, popups 700) are read
      // over the shop's pin, never behind it. Its stem runs under the pins
      // (600), so a line to the shop never crosses a site.
      map.createPane("shopAnchor").style.zIndex = "620";
      map.createPane("shopStem").style.zIndex = "590";

      mapRef.current = map;
      setMapInstance(map);
    });

    return () => {
      isCancelled = true;
      if (mapRef.current) {
        if (viewportStorageKey)
          persistMapView(mapRef.current, viewportStorageKey, lastFitRef, restoredViewRef);
        mapRef.current.remove();
        markersRef.current.clear();
        mapRef.current = null;
        lastFitRef.current = null;
        setMapInstance(null);
      }
    };
  }, [center.latitude, center.longitude, viewportStorageKey, zoom]);

  useOverviewAndCamera({
    mapInstance,
    mapRef,
    allCoordinates,
    zoom,
    viewportStorageKey,
    lastFitRef,
    restoredViewRef,
    markers: markersRef.current,
  });

  // Render only pins near the viewport and cluster close points to keep marker
  // work proportional to the visible map while retaining every site in bounds.
  useEffect(() => {
    if (!mapInstance) return;
    return mountMarkers({
      map: mapInstance,
      isMounted: () => mapRef.current === mapInstance,
      markers: markersRef.current,
      activePin: activePinIdRef,
      pins,
      shopAnchor,
      shopLabel,
      clusterLabel,
      loadPinDetails,
      pinDetailsWords,
      onSelect: (pinId) => {
        setActivePinId(pinId);
        onSelectPin?.(pinId);
      },
      onViewChange,
    });
  }, [
    clusterLabel,
    mapInstance,
    onSelectPin,
    onViewChange,
    pins,
    shopAnchor,
    shopLabel,
    loadPinDetails,
    pinDetailsWords,
  ]);

  // Selecting a site moves only the map. It never scrolls the page to the list.
  useEffect(() => {
    if (!mapInstance) return;
    activePinIdRef.current = activePinId;
    selectMapPin(mapInstance, pins, activePinId, markersRef.current);
  }, [activePinId, mapInstance, pins]);

  return <div ref={containerRef} className={className} />;
}

/**
 * Keep the untouched overview fitted as its container changes size, and keep
 * the reader's own camera, never a fit, for the next visit in this tab.
 */
function useOverviewAndCamera({
  mapInstance,
  mapRef,
  allCoordinates,
  zoom,
  viewportStorageKey,
  lastFitRef,
  restoredViewRef,
  markers,
}: {
  mapInstance: LeafletMap | null;
  mapRef: { current: LeafletMap | null };
  allCoordinates: [number, number][];
  zoom: number;
  viewportStorageKey: string | undefined;
  lastFitRef: { current: FittedOverview | null };
  restoredViewRef: { current: boolean };
  markers: ReadonlyMap<string, LeafletMarker>;
}) {
  useEffect(() => {
    if (!mapInstance || allCoordinates.length === 0 || restoredViewRef.current) return;
    // A fit without animation ends its move before it is recorded as the
    // overview, so the camera is settled again once it is: a fit is never kept.
    const settle = viewportStorageKey
      ? () => persistMapView(mapInstance, viewportStorageKey, lastFitRef, restoredViewRef)
      : undefined;
    return keepOverviewFitted(mapInstance, {
      coordinates: allCoordinates,
      zoom,
      lastFit: lastFitRef,
      markers,
      onFitted: settle,
    });
  }, [allCoordinates, lastFitRef, mapInstance, markers, restoredViewRef, viewportStorageKey, zoom]);

  useEffect(() => {
    if (!mapInstance || !viewportStorageKey) return;
    const saveView = () => {
      if (mapRef.current === mapInstance) {
        persistMapView(mapInstance, viewportStorageKey, lastFitRef, restoredViewRef);
      }
    };
    saveView();
    mapInstance.on("moveend", saveView);
    return () => {
      saveView();
      mapInstance.off("moveend", saveView);
    };
  }, [lastFitRef, mapInstance, mapRef, restoredViewRef, viewportStorageKey]);
}
