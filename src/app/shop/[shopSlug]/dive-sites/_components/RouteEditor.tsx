"use client";

import { useEffect, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { MapEmbed } from "@/components/MapEmbed";
import { RouteWaypoint } from "@/components/RouteWaypoint";
import { buttonClass } from "@/components/ui/button";
import { byPlace } from "@/components/ui/by-place";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import {
  DEFAULT_ROUTE_ZOOM,
  hasRoute,
  MAX_ROUTE_POINTS,
  MAX_ROUTE_ZOOM,
  MIN_ROUTE_ZOOM,
  type RoutePoint,
  routePathD,
} from "@/lib/sites/dive-site-route";

/** Draw a route on the site's terrain view. */
// length-ok: over the limit when the rule was set
export function RouteEditor({
  initialPoints,
  initialLabel,
  initialNote,
  initialZoom,
  latitude,
  longitude,
}: {
  initialPoints: RoutePoint[];
  initialLabel: string;
  initialNote: string;
  initialZoom: number;
  /** The site's stored coordinates; null on a brand-new site with none typed yet. */
  latitude: number | null;
  longitude: number | null;
}) {
  const t = useStaffTranslations();
  const [points, setPoints] = useState<RoutePoint[]>(initialPoints);
  const [zoom, setZoom] = useState(initialZoom || DEFAULT_ROUTE_ZOOM);
  const [coordinates, setCoordinates] = useState<{ lat: number; lng: number } | null>(
    typeof latitude === "number" && typeof longitude === "number"
      ? { lat: latitude, lng: longitude }
      : null,
  );
  const rootRef = useRef<HTMLDivElement>(null);

  // Read the sibling uncontrolled coordinate fields so new sites can draw
  // before saving; SiteFormShell restores them after a refused submit.
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    const form = rootRef.current?.closest("form");
    if (!form) return;
    const latField = form.elements.namedItem("forecastLatitude");
    const lngField = form.elements.namedItem("forecastLongitude");
    if (!(latField instanceof HTMLInputElement) || !(lngField instanceof HTMLInputElement)) return;
    const read = () => {
      const lat = Number.parseFloat(latField.value);
      const lng = Number.parseFloat(lngField.value);
      setCoordinates(
        Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
          ? { lat, lng }
          : null,
      );
    };
    read();
    latField.addEventListener("input", read);
    lngField.addEventListener("input", read);
    return () => {
      latField.removeEventListener("input", read);
      lngField.removeEventListener("input", read);
    };
  }, []);

  const full = points.length >= MAX_ROUTE_POINTS;

  function addPoint(event: React.MouseEvent<HTMLButtonElement>) {
    if (full) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const x = ((event.clientX - box.left) / box.width) * 100;
    const y = ((event.clientY - box.top) / box.height) * 100;
    setPoints((current) => [
      ...current,
      { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 },
    ]);
  }

  const count = Math.min(points.length, MAX_ROUTE_POINTS);
  const status =
    count === MAX_ROUTE_POINTS
      ? t("diveSites.form.route.status.full", { count })
      : count === 0
        ? t("diveSites.form.route.status.empty")
        : count === 1
          ? t("diveSites.form.route.status.one")
          : t("diveSites.form.route.status.some", { count });

  return (
    // The form's route section supplies the legend (ADR 20260827-the-shops-shelves).
    <div ref={rootRef}>
      <input type="hidden" name="routePoints" value={JSON.stringify(points)} />
      <input type="hidden" name="routeZoom" value={zoom} />

      {coordinates ? (
        <>
          <div className="overflow-hidden rounded-lg border border-border">
            <MapEmbed
              title={t("diveSites.form.route.mapAriaLabel")}
              latitude={coordinates.lat}
              longitude={coordinates.lng}
              zoom={zoom}
              className="h-[calc(18rem+4rem)]"
            >
              <button
                type="button"
                aria-label={t("diveSites.form.route.mapAriaLabel")}
                onClick={addPoint}
                className="absolute inset-0 h-full w-full cursor-crosshair rounded-t-lg focus-visible:focus-ring-inset"
              />
              <svg
                viewBox="0 0 100 100"
                className="pointer-events-none absolute inset-0 h-full w-full"
                aria-hidden="true"
                preserveAspectRatio="none"
              >
                {hasRoute(points) ? (
                  <path
                    d={routePathD(points)}
                    fill="none"
                    stroke="var(--accent)"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2.25"
                    vectorEffect="non-scaling-stroke"
                  />
                ) : null}
              </svg>
              {byPlace(points, (point, index) => (
                <RouteWaypoint
                  point={point}
                  className={`border-surface ${
                    index === 0
                      ? "bg-primary"
                      : index === points.length - 1
                        ? "bg-accent"
                        : "bg-surface"
                  }`}
                />
              ))}
            </MapEmbed>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <p className="me-auto text-sm text-muted" aria-live="polite">
              {status}
            </p>
            <span className="flex items-center gap-2">
              <span className="text-sm font-medium text-muted">
                {t("diveSites.form.route.zoomLabel")}
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(MIN_ROUTE_ZOOM, z - 1))}
                disabled={zoom <= MIN_ROUTE_ZOOM}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                {t("diveSites.form.route.zoomOut")}
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(MAX_ROUTE_ZOOM, z + 1))}
                disabled={zoom >= MAX_ROUTE_ZOOM}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                {t("diveSites.form.route.zoomIn")}
              </button>
            </span>
            <span className="flex items-center gap-5">
              <button
                type="button"
                onClick={() => setPoints((current) => current.slice(0, -1))}
                disabled={points.length === 0}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                {t("diveSites.form.route.undo")}
              </button>
              <button
                type="button"
                onClick={() => setPoints([])}
                disabled={points.length === 0}
                className={buttonClass({ variant: "ghost", size: "sm", flush: true })}
              >
                {t("diveSites.form.route.clear")}
              </button>
            </span>
          </div>
        </>
      ) : (
        // Nested in a section, so use the compact shared empty state.
        <EmptyState title={t("diveSites.form.route.needsCoordinates")} icon={false} />
      )}

      <FieldGrid columns={2} className="mt-4">
        <Field label={t("diveSites.form.route.labelLabel")} hint={t("diveSites.form.optionalHint")}>
          <input
            name="routeLabel"
            maxLength={80}
            defaultValue={initialLabel}
            placeholder={t("diveSites.form.route.labelPlaceholder")}
            className={controlClass}
          />
        </Field>
        <Field label={t("diveSites.form.route.noteLabel")} hint={t("diveSites.form.optionalHint")}>
          <input
            name="routeNote"
            maxLength={240}
            defaultValue={initialNote}
            placeholder={t("diveSites.form.route.notePlaceholder")}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
    </div>
  );
}
