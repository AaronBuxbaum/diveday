import type { StaffTranslator } from "@/i18n/staff-messages";
import { MAX_ROUTE_POINTS } from "@/lib/sites/dive-site-route";
import type { RouteEditorCopy } from "./RouteEditor";

/** Resolve the editor's words, including one status sentence per waypoint count. */
export function routeEditorCopy(t: StaffTranslator): RouteEditorCopy {
  return {
    needsCoordinates: t("diveSites.form.route.needsCoordinates"),
    labelLabel: t("diveSites.form.route.labelLabel"),
    labelPlaceholder: t("diveSites.form.route.labelPlaceholder"),
    noteLabel: t("diveSites.form.route.noteLabel"),
    notePlaceholder: t("diveSites.form.route.notePlaceholder"),
    optional: t("diveSites.form.optionalHint"),
    zoomLabel: t("diveSites.form.route.zoomLabel"),
    zoomIn: t("diveSites.form.route.zoomIn"),
    zoomOut: t("diveSites.form.route.zoomOut"),
    undo: t("diveSites.form.route.undo"),
    clear: t("diveSites.form.route.clear"),
    mapAriaLabel: t("diveSites.form.route.mapAriaLabel"),
    status: Array.from({ length: MAX_ROUTE_POINTS + 1 }, (_unused, count) =>
      count === MAX_ROUTE_POINTS
        ? t("diveSites.form.route.status.full", { count })
        : count === 0
          ? t("diveSites.form.route.status.empty")
          : count === 1
            ? t("diveSites.form.route.status.one")
            : t("diveSites.form.route.status.some", { count }),
    ),
  };
}
