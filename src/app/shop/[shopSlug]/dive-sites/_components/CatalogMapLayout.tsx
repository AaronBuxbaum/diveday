"use client";

import { type ReactNode, useMemo, useState } from "react";
import { LazySiteMap } from "@/components/map/LazySiteMap";
import { MapWheelHint } from "@/components/map/MapWheelHint";
import type { MapPin, MapPinDetails, ShopAnchor } from "@/components/map/SiteMap";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

import type { CatalogMapPin } from "../catalog-map-pins";
import { FilterByMapSwitch, useMapFollow } from "./useMapFollow";

export function CatalogMapLayout({
  shopAnchor,
  viewportStorageKey,
  pins: compactPins,
  catalogPageHref,
  loadDetails,
  views,
  areaCount,
  scoped,
  baseHref,
  children,
}: {
  shopAnchor: ShopAnchor | null;
  viewportStorageKey?: string;
  pins: CatalogMapPin[];
  catalogPageHref: string;
  loadDetails: (slug: string) => Promise<MapPinDetails | null>;
  views?: ReactNode;
  areaCount: string;
  scoped: boolean;
  baseHref: string;
  children: ReactNode;
}) {
  const t = useStaffTranslations();
  const openSiteLabel = t("diveSites.map.openSite");
  const loadingDetails = t("diveSites.map.loadingDetails");
  const detailsUnavailable = t("diveSites.map.detailsUnavailable");
  const pinDetailsWords = useMemo(
    () => ({ loadingDetails, detailsUnavailable }),
    [loadingDetails, detailsUnavailable],
  );
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const follow = useMapFollow({ scoped, baseHref });

  const pins = useMemo(
    () =>
      compactPins.map(
        ({ slug, ...pin }): MapPin => ({
          ...pin,
          href: `${catalogPageHref}&template=${encodeURIComponent(slug)}`,
          hrefLabel: openSiteLabel,
          tone: "primary",
        }),
      ),
    [compactPins, catalogPageHref, openSiteLabel],
  );
  // Only successful detail reads are retained, for this revision's pin set.
  const loadPinDetails = useMemo(() => {
    const details = new Map<string, Promise<MapPinDetails | null>>();
    return (id: string) => {
      const pin = compactPins.find((candidate) => candidate.id === id);
      if (!pin) return Promise.resolve(null);
      let pending = details.get(id);
      if (!pending) {
        pending = loadDetails(pin.slug)
          .then((result) => {
            if (!result) details.delete(id);
            return result;
          })
          .catch((error: unknown) => {
            details.delete(id);
            throw error;
          });
        details.set(id, pending);
      }
      return pending;
    };
  }, [compactPins, loadDetails]);

  const defaultCenter = shopAnchor
    ? { latitude: shopAnchor.latitude, longitude: shopAnchor.longitude }
    : pins[0]
      ? { latitude: pins[0].latitude, longitude: pins[0].longitude }
      : { latitude: 25.0117, longitude: -80.4223 };

  return (
    <div className="mt-6 flex flex-col gap-8">
      <div
        data-testid="map-container"
        className="relative isolate h-[440px] w-full overflow-hidden rounded-xl border border-border bg-surface shadow-sm sm:h-[540px] lg:h-[620px]"
      >
        <MapWheelHint hint={t("diveSites.map.zoomHint")}>
          <LazySiteMap
            viewportStorageKey={viewportStorageKey}
            center={defaultCenter}
            zoom={10}
            shopAnchor={shopAnchor}
            pins={pins}
            loadPinDetails={loadPinDetails}
            pinDetailsWords={pinDetailsWords}
            clusterLabel={t("diveSites.map.clusterLabel")}
            selectedPinId={selectedPinId}
            onSelectPin={setSelectedPinId}
            onViewChange={follow.onViewChange}
            className="h-full w-full"
          />
        </MapWheelHint>
        {views ? (
          <div className="absolute bottom-3 start-3 z-[1000] w-80 max-w-[calc(100%-1.5rem)]">
            {views}
          </div>
        ) : null}
        <FilterByMapSwitch
          following={follow.following}
          onToggle={follow.toggle}
          label={t("diveSites.list.followMap")}
          count={areaCount}
        />
      </div>

      <div className="min-w-0 w-full">{children}</div>
    </div>
  );
}
