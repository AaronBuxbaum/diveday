import type { Map as LeafletMap, Marker as LeafletMarker } from "leaflet";
import { mapTargetIsVisible } from "./map-clustering";
import type { SiteMapProps } from "./SiteMap";
import {
  addClusterMarker,
  addShopMarker,
  addShopStem,
  bindSiteTooltip,
  bindTooltipFocus,
  createSiteMarker,
  groupsInView,
  mapControlRectangles,
  updateOpenPopup,
  updateShopMarkerPosition,
} from "./site-map-markers";
import { viewArea } from "./site-map-view";

type MarkerLayer = Pick<
  SiteMapProps,
  "pins" | "shopAnchor" | "clusterLabel" | "loadPinDetails" | "pinDetailsWords" | "onViewChange"
> & {
  map: LeafletMap;
  isMounted: () => boolean;
  markers: Map<string, LeafletMarker>;
  activePin: { current: string | null };
  shopLabel: string;
  onSelect: (pinId: string | null) => void;
};

export function mountMarkers(options: MarkerLayer) {
  const { map, isMounted, markers, activePin, onSelect, onViewChange } = options;
  let isCancelled = false;
  let updateQueued = false;
  let isClearingMarkers = false;
  let isSelecting = false;
  let popupOpen = false;
  let leaflet: typeof import("leaflet") | null = null;

  const clearMarkers = (keepKey?: string) => {
    isClearingMarkers = true;
    try {
      if (!keepKey) map.closePopup();
      markers.forEach((marker, key) => {
        if (key === keepKey) return;
        marker.remove();
        markers.delete(key);
      });
    } finally {
      isClearingMarkers = false;
    }
  };

  const updateShop = () =>
    updateShopMarkerPosition(
      map,
      markers.get("shop-anchor"),
      markers.values(),
      markers.get("shop-stem"),
    );

  // A pin answers its own button's click, never Leaflet's: Leaflet drops a
  // click while it thinks the map was last dragged, and a pin's press never
  // reaches the map to tell it otherwise, so after any drag a pin could go
  // dead until the empty map was pressed. The click stops
  // at the button, so Leaflet neither drops it nor toggles the card shut.
  const selectFromMap = (pinId: string, marker: LeafletMarker) => {
    isSelecting = true;
    try {
      activePin.current = pinId;
      marker.closeTooltip();
      marker.openPopup();
    } finally {
      isSelecting = false;
    }
    onSelect(pinId);
  };

  const renderMarkers = (
    L: typeof import("leaflet"),
    openSelectedPopup = false,
    keepSelectedPopup = false,
  ) => {
    if (isCancelled || !isMounted()) return;
    const keepKey = keepSelectedPopup ? `site:${activePin.current}` : undefined;
    clearMarkers(keepKey);

    drawMarkers(L, options, {
      keepSelected: keepKey !== undefined,
      openSelectedPopup,
      isCurrent: () => !isCancelled,
      onPinPress: selectFromMap,
    });
    updateShop();
  };

  const scheduleRender = () => {
    if (updateQueued) return;
    updateQueued = true;
    queueMicrotask(() => {
      updateQueued = false;
      // Leaflet can emit moveend during auto-pan before popupopen. Check
      // again here and retain the selected card (including its focus) while
      // refreshing the other sites. A cluster card stays intact until closed.
      if (!leaflet || isCancelled) return;
      const selectedMarker = markers.get(`site:${activePin.current}`);
      if (!popupOpen) renderMarkers(leaflet);
      else if (selectedMarker?.isPopupOpen()) renderMarkers(leaflet, false, true);
    });
  };

  const handleViewEnd = () => {
    onViewChange?.(viewArea(map));
    updateShop();
    scheduleRender();
  };
  const handleSelect = () => {
    if (leaflet) renderMarkers(leaflet, true);
  };
  const handleResize = () => {
    updateShop();
    markers.forEach(updateOpenPopup);
  };
  const handlePopupOpen = () => {
    popupOpen = true;
  };
  const handlePopupClose = () => {
    popupOpen = false;
    // Opening another site's card closes this one on the way; that is a
    // new selection, not a cleared one.
    if (!isClearingMarkers && !isSelecting) {
      activePin.current = null;
      onSelect(null);
      scheduleRender();
    }
  };

  void import("leaflet").then((L) => {
    if (isCancelled || !isMounted()) return;
    leaflet = L;
    map.on("zoomend moveend", handleViewEnd);
    map.on("resize", handleResize);
    map.on("siteselect", handleSelect);
    map.on("popupopen", handlePopupOpen);
    map.on("popupclose", handlePopupClose);
    renderMarkers(L, true);
  });

  return () => {
    isCancelled = true;
    map.off("zoomend moveend", handleViewEnd);
    map.off("resize", handleResize);
    map.off("siteselect", handleSelect);
    map.off("popupopen", handlePopupOpen);
    map.off("popupclose", handlePopupClose);
  };
}

function drawMarkers(
  L: typeof import("leaflet"),
  {
    map,
    markers,
    activePin,
    pins,
    shopAnchor,
    shopLabel,
    clusterLabel,
    loadPinDetails,
    pinDetailsWords,
  }: MarkerLayer,
  {
    keepSelected,
    openSelectedPopup,
    isCurrent,
    onPinPress,
  }: {
    keepSelected: boolean;
    openSelectedPopup: boolean;
    isCurrent: () => boolean;
    onPinPress: (pinId: string, marker: LeafletMarker) => void;
  },
) {
  const mapSize = map.getSize();
  const inViewport = mapSize.x > 0 && mapSize.y > 0;
  const controlRectangles = mapControlRectangles(map.getContainer());
  const groups = groupsInView(map, pins, shopAnchor, activePin.current, controlRectangles);
  // Geographic shop/site/cluster positions and their distinct roles do
  // not form a uniform control row. Size, focus and overlap rules still apply.
  if (shopAnchor) {
    markers.set("shop-stem", addShopStem(L, map, shopAnchor));
    markers.set("shop-anchor", addShopMarker(L, map, shopAnchor, shopLabel, markers));
  }
  groups.forEach((group, groupIndex) => {
    const pin = group[0];
    if (!pin) return;
    const isSelected = pin.id === activePin.current;
    if (isSelected && keepSelected) return;
    const position: [number, number] = [pin.latitude, pin.longitude];
    if (
      inViewport &&
      !isSelected &&
      !mapTargetIsVisible(map.latLngToContainerPoint(position), 58, mapSize, controlRectangles)
    ) {
      return;
    }

    if (group.length > 1) {
      markers.set(`cluster:${groupIndex}`, addClusterMarker(L, map, group, position, clusterLabel));
      return;
    }

    const { button, marker } = createSiteMarker(L, map, pin, isSelected, {
      load: loadPinDetails,
      words: pinDetailsWords,
      isCurrent,
    });
    // The open card already names the selected site; its hover label
    // would only cover the card.
    if (!isSelected) bindSiteTooltip(marker, pin);
    bindTooltipFocus(marker, "button");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      onPinPress(pin.id, marker);
    });
    markers.set(`site:${pin.id}`, marker);
    if (isSelected && openSelectedPopup) marker.openPopup();
  });
}
