import type { Map as LeafletMap, Marker as LeafletMarker } from "leaflet";
import { clusterMapPoints, mapTargetIsVisible, separateShopAnchor } from "./map-clustering";
import { labelRectangle, placeMapLabel, rectanglesOverlap } from "./map-label-placement";
import {
  createClusterButton,
  createClusterPopup,
  createShopLandmark,
  createSiteButton,
  createSitePopup,
  createSiteTooltip,
} from "./map-markup";
import { loadSitePopupDetails } from "./map-popup-details";
import type { MapPin, ShopAnchor, SiteMapProps } from "./SiteMap";

export function groupsInView(
  map: LeafletMap,
  pins: SiteMapProps["pins"],
  shopAnchor: SiteMapProps["shopAnchor"],
  activePinId: string | null,
  controlRectangles: ReturnType<typeof mapControlRectangles>,
) {
  const visibleBounds = map.getBounds().pad(0.35);
  const mapSize = map.getSize();
  const inViewport = mapSize.x > 0 && mapSize.y > 0;
  const visiblePoints = pins
    .filter((pin) => !inViewport || visibleBounds.contains([pin.latitude, pin.longitude]))
    .map((pin) => {
      const projected = map.project([pin.latitude, pin.longitude], map.getZoom());
      return { pin, x: projected.x, y: projected.y };
    });

  const shopPoint =
    shopAnchor && inViewport
      ? map.project([shopAnchor.latitude, shopAnchor.longitude], map.getZoom())
      : null;
  const { groups } = separateShopAnchor(
    clusterMapPoints(visiblePoints, activePinId),
    visiblePoints,
    shopPoint,
    (pin) =>
      mapTargetIsVisible(
        map.latLngToContainerPoint([pin.latitude, pin.longitude]),
        58,
        mapSize,
        controlRectangles,
      ),
  );
  return groups;
}

export function addClusterMarker(
  L: typeof import("leaflet"),
  map: LeafletMap,
  group: Parameters<typeof openMapCluster>[3],
  position: [number, number],
  clusterLabel: SiteMapProps["clusterLabel"],
) {
  const count = group.length;
  const label = `${count} ${clusterLabel}`;
  const button = createClusterButton(count, label);
  const icon = L.divIcon({
    html: button,
    className: "leaflet-site-cluster-marker",
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
  // The first point is a real representative with clear target
  // spacing; averaging positions would put neighbors together again.
  const marker = L.marker(position, {
    icon,
    keyboard: false,
    autoPanOnFocus: false,
    zIndexOffset: 600,
  }).addTo(map);
  const tooltip = document.createElement("span");
  tooltip.textContent = label;
  marker.bindTooltip(tooltip, {
    direction: "top",
    offset: [0, -15],
    opacity: 1,
    className: "leaflet-site-tooltip",
  });
  bindTooltipFocus(marker, "button");
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    openMapCluster(L, map, marker, group, clusterLabel);
  });
  return marker;
}

function openMapCluster(
  L: typeof import("leaflet"),
  map: LeafletMap,
  marker: LeafletMarker,
  group: MapPin[],
  clusterLabel: string,
) {
  const currentZoom = map.getZoom();
  const maximumZoom = map.getMaxZoom();
  const targetZoom = Number.isFinite(maximumZoom) && maximumZoom >= 0 ? maximumZoom : 19;
  if (currentZoom < targetZoom) {
    const bounds = L.latLngBounds(group.map((pin) => [pin.latitude, pin.longitude]));
    const fittedZoom = map.getBoundsZoom(bounds, false, L.point(96, 96));
    if (fittedZoom <= currentZoom) {
      map.setView(bounds.getCenter(), Math.min(targetZoom, currentZoom + 1));
    } else {
      map.fitBounds(bounds, { padding: [48, 48], maxZoom: targetZoom });
    }
    return;
  }

  marker
    .bindPopup(createClusterPopup(group, clusterLabel), {
      className: "leaflet-site-cluster-popup",
      maxWidth: 360,
      autoPanPaddingTopLeft: [12, 110],
      autoPanPaddingBottomRight: [12, 12],
    })
    .openPopup();
}

/** Marker appearance and popup loading are one concern, separate from viewport dealing. */
export function createSiteMarker(
  L: typeof import("leaflet"),
  map: LeafletMap,
  pin: MapPin,
  isSelected: boolean,
  details: {
    load: SiteMapProps["loadPinDetails"];
    words: SiteMapProps["pinDetailsWords"];
    isCurrent: () => boolean;
  },
) {
  const { load: loadPinDetails, words: pinDetailsWords } = details;
  const colorClass =
    pin.tone === "warning"
      ? "bg-warning-strong text-surface"
      : pin.tone === "primary"
        ? "bg-primary text-surface"
        : "bg-surface text-foreground";
  const ringClass = isSelected
    ? "ring-4 ring-primary scale-110 z-50"
    : "ring-2 ring-surface hover:scale-105";
  const button = createSiteButton(pin, colorClass, ringClass);
  const icon = L.divIcon({
    html: button,
    className: "leaflet-site-marker",
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    popupAnchor: [0, -24],
  });
  const marker = L.marker([pin.latitude, pin.longitude], {
    icon,
    keyboard: false,
    autoPanOnFocus: false,
    zIndexOffset: isSelected ? 1000 : 100,
  }).addTo(map);

  const popupContent = createSitePopup(pin);
  marker.bindPopup(popupContent, {
    className: "leaflet-site-popup",
    maxWidth: 320,
    autoPanPaddingTopLeft: [12, 110],
    autoPanPaddingBottomRight: [12, 12],
  });
  if (loadPinDetails && pinDetailsWords) {
    let pending = false;
    let loaded = false;
    marker.on("popupopen", () => {
      if (pending || loaded) return;
      pending = true;
      void loadSitePopupDetails(popupContent, pin, loadPinDetails, pinDetailsWords).then((ok) => {
        loaded = ok;
        pending = false;
        if (details.isCurrent() && marker.isPopupOpen()) updateOpenPopup(marker);
      });
    });
  }
  return { button, marker };
}

export function updateOpenPopup(marker: LeafletMarker) {
  if (!marker.isPopupOpen()) return;
  const popup = marker.getPopup();
  if (!popup) return;
  const focused = document.activeElement;
  const restoreFocus = focused instanceof HTMLElement && popup.getElement()?.contains(focused);
  // Public update reattaches DOM content while measuring its resized layout.
  // Keep the same keyboard target, without scrolling or taking outside focus.
  popup.update();
  if (restoreFocus && focused.isConnected) focused.focus({ preventScroll: true });
}

export function mapControlRectangles(container: HTMLElement) {
  const mapRectangle = container.getBoundingClientRect();
  return Array.from(container.querySelectorAll(".leaflet-control"))
    .map((control) => control.getBoundingClientRect())
    .filter((control) => control.width > 0 && control.height > 0)
    .map((control) => ({
      left: control.left - mapRectangle.left,
      right: control.right - mapRectangle.left,
      top: control.top - mapRectangle.top,
      bottom: control.bottom - mapRectangle.top,
    }));
}

export function addShopMarker(
  L: typeof import("leaflet"),
  map: LeafletMap,
  anchor: ShopAnchor,
  label: string,
  markers: ReadonlyMap<string, LeafletMarker>,
): LeafletMarker {
  const icon = L.divIcon({
    html: createShopLandmark(anchor.name || label),
    className: "leaflet-shop-marker",
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
  const marker = L.marker([anchor.latitude, anchor.longitude], {
    icon,
    keyboard: false,
    pane: "shopAnchor",
    autoPanOnFocus: false,
    zIndexOffset: 2000,
  }).addTo(map);
  const tooltip = document.createElement("span");
  tooltip.textContent = anchor.name || label;
  marker.bindTooltip(tooltip, {
    direction: "top",
    offset: [0, -68],
    opacity: 1,
    className: "leaflet-site-tooltip leaflet-shop-tooltip",
  });
  marker.on("tooltipopen", () =>
    updateShopMarkerPosition(map, marker, markers.values(), markers.get("shop-stem")),
  );
  bindTooltipFocus(marker, "[role=img]");
  updateShopMarkerPosition(map, marker, [], markers.get("shop-stem"));
  return marker;
}

/** The line from a shop badge pushed aside back to the shop's own spot. */
export function addShopStem(
  L: typeof import("leaflet"),
  map: LeafletMap,
  anchor: ShopAnchor,
): LeafletMarker {
  return L.marker([anchor.latitude, anchor.longitude], {
    icon: L.divIcon({
      html: '<span class="leaflet-shop-stem__line"></span>',
      className: "leaflet-shop-stem",
      iconSize: [0, 0],
    }),
    interactive: false,
    keyboard: false,
    pane: "shopStem",
  }).addTo(map);
}

/**
 * Place the shop's badge on its own spot, or beside it when a pin or a control
 * is there, with a stem back only then. A shop off the map is not drawn at
 * all: a badge pinned to the edge read as a shop that was there.
 */
export function updateShopMarkerPosition(
  map: LeafletMap,
  marker?: LeafletMarker,
  markers: Iterable<LeafletMarker> = [],
  stem?: LeafletMarker,
) {
  const element = marker?.getElement();
  if (!marker || !element) return;
  const stemElement = stem?.getElement();
  const point = map.latLngToContainerPoint(marker.getLatLng());
  const size = map.getSize();
  const onMap = point.x >= 0 && point.y >= 0 && point.x <= size.x && point.y <= size.y;
  element.style.display = onMap ? "" : "none";
  if (!onMap) {
    marker.closeTooltip();
    if (stemElement) stemElement.style.display = "none";
    return;
  }
  const controls = mapControlRectangles(map.getContainer());
  const targets = [...controls];
  for (const layer of markers) {
    if (layer === marker) continue;
    const target = layer.getElement();
    if (
      !target?.classList.contains("leaflet-site-marker") &&
      !target?.classList.contains("leaflet-site-cluster-marker")
    )
      continue;
    targets.push(labelRectangle(map.latLngToContainerPoint(layer.getLatLng()), { x: 58, y: 58 }));
  }
  const badge = placeMapLabel(point, { x: 44, y: 44 }, size, targets);
  const dx = badge.x - point.x;
  const dy = badge.y - point.y;
  element.style.marginLeft = `${dx - 22}px`;
  element.style.marginTop = `${dy - 22}px`;
  if (stemElement) {
    // Only a badge moved off its spot needs a line back to it; one still
    // covering the spot (within its own radius) points at it already.
    const length = Math.hypot(dx, dy);
    stemElement.style.display = length <= 22 ? "none" : "";
    stemElement.style.marginLeft = `${dx}px`;
    stemElement.style.marginTop = `${dy}px`;
    stemElement.style.setProperty("--shop-stem-length", `${length}px`);
    stemElement.style.setProperty("--shop-stem-angle", `${Math.atan2(dx, -dy)}rad`);
  }
  const tooltip = marker.getTooltip();
  if (tooltip) {
    const content = tooltip.getElement();
    const tooltipSize = { x: content?.offsetWidth ?? 0, y: content?.offsetHeight ?? 0 };
    const above = placeMapLabel(
      { x: badge.x, y: badge.y - 26 - tooltipSize.y / 2 },
      tooltipSize,
      size,
      [],
    );
    const aboveRectangle = labelRectangle(above, tooltipSize);
    const fitsAbove =
      aboveRectangle.bottom <= badge.y - 22 &&
      !controls.some((control) => rectanglesOverlap(aboveRectangle, control));
    const position = placeMapLabel(
      fitsAbove ? above : { x: badge.x, y: badge.y + 26 + tooltipSize.y / 2 },
      tooltipSize,
      size,
      controls,
    );
    tooltip.options.direction = "center";
    tooltip.options.offset = [position.x - point.x, position.y - point.y];
    if (marker.isTooltipOpen()) tooltip.update();
  }
}

export function bindSiteTooltip(marker: LeafletMarker, pin: MapPin) {
  marker.bindTooltip(createSiteTooltip(pin), {
    direction: "top",
    offset: [0, -12],
    opacity: 1,
    className: "leaflet-site-tooltip",
  });
}

export function bindTooltipFocus(marker: LeafletMarker, selector: string) {
  const target = marker.getElement()?.querySelector<HTMLElement>(selector);
  target?.addEventListener("focus", () => marker.openTooltip());
  target?.addEventListener("blur", () => marker.closeTooltip());
}

export function selectMapPin(
  map: LeafletMap,
  pins: MapPin[],
  activePinId: string | null,
  markers: ReadonlyMap<string, LeafletMarker>,
) {
  // Preserve the marker and its open card when only selection changes. Closing
  // and recreating it would leave Leaflet's fading old popup beside the new one.
  markers.forEach((mapMarker, key) => {
    if (!key.startsWith("site:")) return;
    const selected = key === `site:${activePinId}`;
    mapMarker.setZIndexOffset(selected ? 1000 : 100);
    if (selected) {
      mapMarker.closeTooltip();
      mapMarker.unbindTooltip();
    } else if (!mapMarker.getTooltip()) {
      const pin = pins.find((candidate) => key === `site:${candidate.id}`);
      if (pin) bindSiteTooltip(mapMarker, pin);
    }
    const button = mapMarker.getElement()?.querySelector("button");
    for (const className of ["ring-4", "ring-primary", "scale-110", "z-50"]) {
      button?.classList.toggle(className, selected);
    }
    for (const className of ["ring-2", "ring-surface", "hover:scale-105"]) {
      button?.classList.toggle(className, !selected);
    }
  });
  if (!activePinId) return;
  const pin = pins.find((candidate) => candidate.id === activePinId);
  if (!pin) return;

  const position: [number, number] = [pin.latitude, pin.longitude];
  if (!map.getBounds().contains(position)) {
    map.panTo(position, { animate: true });
  }
  const marker = markers.get(`site:${activePinId}`);
  if (marker) {
    if (!marker.isPopupOpen()) marker.openPopup();
  } else {
    // A list can select a site that currently belongs to a cluster.
    map.fire("siteselect");
  }
}
