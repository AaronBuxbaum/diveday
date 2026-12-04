import { isMarineLifeSlug, type MarineLifeSlug } from "@/db/sites/marine-life-catalog";
import { unguardFormula } from "@/lib/platform/csv-formula";
import { isManagedStorageUrl } from "@/lib/platform/storage/blob-host";
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_CELL_LENGTH,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  parseCsv,
  widestRow,
} from "@/lib/records/import";
import { normalizeImportKey } from "@/lib/records/import-key";
import { MAX_ENTERED_DEPTH_METERS } from "@/lib/sites/depth-units";
import { DIVE_SITE_DIFFICULTIES, type DiveSiteDifficulty } from "@/lib/sites/dive-site-difficulty";
import { type DiveSiteLandmark, parseDiveSiteLandmarks } from "@/lib/sites/dive-site-landmarks";
import { parseRoutePoints, parseRouteZoom, type RoutePoint } from "@/lib/sites/dive-site-route";
import { DOCK_DAY_LIMITS } from "@/lib/sites/diver-planning";
import { TIDE_PREFERENCES, type TidePreference } from "@/lib/sites/tides";
import { parseServiceWindow, type ServiceWindow } from "@/lib/trips/service-window";
import { MAX_SITE_IMAGES } from "./rules";

/**
 * **Reading a `dive_sites.csv` back** — the half of the export bundle that did
 * not exist while three comments in and around it described a round trip
 * (issue #1771).
 *
 * This is not the shape the contacts and gear importers have, and the
 * difference is the whole design. Those read a *competitor's* file: an unknown
 * header is guessed at through an alias table, because the alternative is a
 * shop hand-editing a spreadsheet before it can leave its old system. This
 * reads **DiveDay's own** export, so there is nothing to guess and guessing
 * would be the failure mode: a column this parser does not recognise is either
 * one a later DiveDay wrote and this one would silently drop, or one the shop
 * added by hand and this one would silently ignore. Both are a restore that
 * quietly loses a fact, which the issue's own reasoning calls worse than no
 * importer at all. So an unrecognised column refuses the **file**.
 *
 * A *missing* recognised column is fine and says nothing: a shop that deleted
 * the `conservation_note` column from its copy meant to leave those notes
 * behind. Only `name` is required, because it is the one column a site cannot
 * be restored without and the key a row matches on when its id is gone.
 */
export type PreparedDiveSiteImportRow = {
  /** 1-based, counting the header, so it names the line a spreadsheet shows. */
  rowNumber: number;
  /**
   * The id the export carried. Used to match a row against this shop's own
   * library and **never written**: a supplied primary key is a shop choosing a
   * uuid, and a restore into a different shop would carry the old one across a
   * tenant boundary for no gain.
   */
  sourceId: string | null;
  name: string;
  description: string | null;
  locationName: string | null;
  difficultyLevel: DiveSiteDifficulty | null;
  /** Empty cell is "not said", never false (issue #2214). */
  snorkelSuitable: boolean | null;
  depthRange: string | null;
  depthMinMeters: number | null;
  maxDepthMeters: number | null;
  expectedBottomTimeMinutes: number | null;
  currentNote: string | null;
  divePlan: string | null;
  conservationNote: string | null;
  fitTone: string | null;
  fitNote: string | null;
  fieldGuideTipsHeading: string | null;
  marineLife: string | null;
  marineLifeDescription: string | null;
  landmarks: DiveSiteLandmark[] | string[] | null;
  minimumCertificationLevel: string | null;
  requiredSpecialties: string[] | null;
  requiresNitrox: boolean | null;
  forecastLatitude: number | null;
  forecastLongitude: number | null;
  tideStationId: string | null;
  /**
   * What the file *claims*. Never what lands: the acknowledgement answers one
   * pairing, so `confirmedStationWrite` (src/db/sites/dive-sites.ts) grants it only
   * where the stored row already holds this station id — which for a fresh
   * site is never (issue #1731).
   */
  tideStationConfirmed: boolean;
  tidePreference: TidePreference | null;
  satelliteImageUrl: string | null;
  routeImageUrl: string | null;
  routePoints: RoutePoint[] | null;
  routeLabel: string | null;
  routeNote: string | null;
  routeZoom: number | null;
  imageUrls: string[] | null;
  planningNote: string | null;
  /** The closure window the bundle carried (loop 5, row 5), or null for an open site. */
  closure: ServiceWindow | null;
  deletedAt: string | null;
  /** Why this row will be skipped, or empty if it will not be. */
  issues: string[];
};

export type PreparedDiveSiteImport = {
  rows: PreparedDiveSiteImportRow[];
  /**
   * Header columns this parser does not know. Non-empty means `fatal` is
   * `unknown_columns`; they are carried so the refusal can name them, because
   * "your file has a column I don't recognise" is not actionable without it.
   */
  unknownColumns: string[];
  fatal:
    | "file_empty"
    | "no_name_column"
    | "unknown_columns"
    | "file_too_large"
    | "too_many_rows"
    | "too_many_columns"
    | "cell_too_long"
    | null;
};

/**
 * Every column `dive_sites.csv` writes, and nothing else.
 *
 * Deliberately a literal list rather than a derivation from the export's own
 * header array: the two live in different modules and a restore that silently
 * tracked a writer it could not actually read back is the failure this list
 * exists to make loud. `dive-site-import.test.ts` asserts the two agree, so
 * adding a column to the export without teaching this file about it is a red
 * test rather than a quiet drop.
 *
 * Five of them are read and not written, and the reasons differ:
 * `id` matches and is never stored; `slug` is minted from the name because two
 * shops' libraries can collide on one; `created_at` is when DiveDay first saw
 * the row rather than anything the shop owns; and `planning_note_at` /
 * `planning_note_by_person_id` are a stamp `planningNoteWrite` owns — it moves
 * the date only when the words move, which is the rule that keeps a note's
 * ninety-day window from resetting on every depth correction (issue #1204).
 */
export const DIVE_SITE_IMPORT_COLUMNS = [
  "id",
  "name",
  "location_name",
  "description",
  "difficulty_level",
  "snorkel_suitable",
  "depth_range",
  "depth_min_meters",
  "max_depth_meters",
  "expected_bottom_time_minutes",
  "current_note",
  "dive_plan",
  "conservation_note",
  "fit_tone",
  "fit_note",
  "field_guide_tips_heading",
  "marine_life",
  "marine_life_description",
  "landmarks",
  "minimum_certification_level",
  "required_specialties",
  "requires_nitrox",
  "forecast_latitude",
  "forecast_longitude",
  "tide_station_id",
  "tide_station_confirmed",
  "tide_preference",
  "satellite_image_url",
  "route_image_url",
  "route_points",
  "route_label",
  "route_note",
  "route_zoom",
  "image_urls",
  "planning_note",
  "planning_note_at",
  "planning_note_by_person_id",
  "closed_from",
  "closed_until",
  "closure_reason",
  "deleted_at",
  "created_at",
] as const;

type Column = (typeof DIVE_SITE_IMPORT_COLUMNS)[number];

/**
 * One cell as the shop typed it: our export guards text that would open as a
 * formula with a leading apostrophe, and `parseCsv` turned the carriage return
 * that guard can precede into a line feed (see `src/lib/records/import/`).
 */
function readCell(value: string | undefined): string | undefined {
  return value === undefined ? undefined : unguardFormula(value.replace(/^'\n/, "'\r"));
}

function text(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Postgres writes a boolean as `true`/`false`; a spreadsheet that opened the
 * file and saved it again writes `TRUE`, and a few write `1`. Anything else is
 * not a yes — a restore must never read a word it does not understand as a
 * shop having said yes to something.
 */
function flag(value: string | null): boolean {
  return value !== null && ["true", "t", "1", "yes", "y"].includes(value.toLowerCase());
}

/**
 * A yes-or-no that may be unsaid: only an explicit answer sets it, and a typo
 * or "maybe" stays null rather than reading as no (domain review A6).
 */
function saidFlag(value: string | null): boolean | null {
  if (value === null) return null;
  const answer = value.toLowerCase();
  if (["true", "t", "1", "yes", "y"].includes(answer)) return true;
  if (["false", "f", "0", "no", "n"].includes(answer)) return false;
  return null;
}

function finiteNumber(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

/**
 * A JSON column, read back only if it parses to the shape it was written as.
 *
 * Anything else is left null and the row carries an issue rather than a guess:
 * half a drawn route is worse than none, because the waypoints are meaningless
 * without the zoom they were drawn at and a partial list renders a line the
 * shop never drew.
 */
function jsonArray(value: string | null): unknown[] | null {
  if (value === null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * **Every shaped column goes through the normalizer that already owns it**,
 * and none of them is re-derived here (security review, issue #1771).
 *
 * `parseRoutePoints`, `parseRouteZoom` and `parseDiveSiteLandmarks` carry caps
 * and clamps a local re-implementation quietly dropped, and their own docblocks
 * name this caller: waypoints "from anywhere untrusted — a form post, a stored
 * row written by an older build, **an import**", with a cap that "is what keeps
 * a stuck finger — or a crafted POST — from storing a thousand-point blob on a
 * row every trip page loads".
 *
 * That cap is load-bearing and the row it protects is public. `DiveSiteMap`
 * reads `site.routePoints` straight off the row, from the diver's trip page,
 * and `routeFocus` does `Math.min(...xs)` — so a route of a hundred thousand
 * waypoints is a `RangeError` on an unauthenticated page, on every request,
 * for as long as the row stands. One cell of one uploaded file.
 */
function shapedRoutePoints(raw: string | null): { points: RoutePoint[] | null; kept: boolean } {
  if (raw === null) return { points: null, kept: true };
  const parsed = jsonArray(raw);
  if (parsed === null) return { points: null, kept: false };
  const points = parseRoutePoints(parsed);
  // The cap is a silent truncation in the parser, which is right for a form
  // post and wrong for a restore: a route the file drew and this stored half of
  // is a line over the wrong water. Refuse the row instead.
  return { points, kept: points.length === parsed.length };
}

function shapedLandmarks(
  raw: string | null,
  ownedPhotoUrls: ReadonlySet<string>,
): {
  landmarks: DiveSiteLandmark[] | null;
  kept: boolean;
} {
  if (raw === null) return { landmarks: null, kept: true };
  const parsed = jsonArray(raw);
  if (parsed === null) return { landmarks: null, kept: false };
  // A landmark photo from a file follows the rule every other photo column
  // does (`managedImageUrl`): root-relative, or a stored photo this shop
  // already holds. The editor's own post can only keep a photo the site
  // already held; a file has no such history, so the shop's holdings stand in.
  const landmarks = parseDiveSiteLandmarks(parsed).map(({ photoUrl, ...landmark }) =>
    photoUrl && managedImageUrl(photoUrl, ownedPhotoUrls) !== null
      ? { ...landmark, photoUrl }
      : landmark,
  );
  return { landmarks, kept: landmarks.length === parsed.length };
}

/**
 * **A photo URL the app holds is first-party, and this does not become the
 * exception.**
 *
 * `StoredPhoto`'s docblock says every photo URL the app holds is one it
 * produced and "nothing else can be written"; ADR 20260724-dive-site-media-ingestion
 * deleted the paste-a-URL form because "a public dive-site page must never make
 * a live request to a staff-chosen third-party host — which would let that host
 * watch every visitor's IP and referrer". A CSV column is a paste-a-URL form
 * with extra steps, so anything that is not ours is dropped.
 *
 * A root-relative path is kept because that is what a local dev and e2e
 * deployment stores; `//host/x` is not root-relative, it is protocol-relative,
 * and it is exactly the shape this refuses.
 *
 * **A stored URL is kept only when this shop already holds it** (issue #2078).
 * Our storage URLs are public and their keys carry no shop, so "on our media
 * origin" says nothing about whose object it is: a file naming another shop's
 * photo, imported here, would let this shop's next editor save that removed it
 * delete the other shop's object. `ownedPhotoUrls` is every photo this shop's
 * own dive sites hold (`diveSitePhotoUrlsHeldByShop`), which is exactly what
 * the shop's own bundle carries, so a restore still round-trips.
 */
function managedImageUrl(value: string | null, ownedPhotoUrls: ReadonlySet<string>): string | null {
  if (!value) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  return isManagedStorageUrl(value) && ownedPhotoUrls.has(value) ? value : null;
}

function stringArray(raw: unknown[] | null): string[] | null {
  if (raw === null) return null;
  const strings = raw.filter((entry): entry is string => typeof entry === "string");
  return strings.length === raw.length ? strings : null;
}

/** The export joins them with `"; "`; blanks collapse rather than becoming empty codes. */
function specialties(value: string | null): string[] | null {
  if (value === null) return null;
  return value
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * `ownedPhotoUrls` is every photo URL this shop's own dive sites already hold;
 * a stored URL outside it is dropped (`managedImageUrl`). Omitted, no stored
 * URL survives at all.
 */
export function prepareDiveSiteImport(
  csv: string,
  ownedPhotoUrls: ReadonlySet<string> = new Set(),
): PreparedDiveSiteImport {
  // **The same four caps the contacts importer enforces**, from the module this
  // one already borrows `parseCsv` from (security review, issue #1771).
  //
  // Skipping them was not a smaller file; it was an unbounded one. The server
  // action's body limit is 16 MB, and `createDiveSite` calls
  // `availableSiteSlug`, which reads *every* live site in the shop on every
  // insert — so N created rows is N queries returning up to N rows, against a
  // database every other tenant shares, inside one server action with no outer
  // transaction and no statement timeout. A file of bare `name` rows is the
  // whole attack, and the owner/manager gate does not help against a careless
  // owner or a file somebody sent them.
  if (new TextEncoder().encode(csv).length > MAX_IMPORT_BYTES)
    return { rows: [], unknownColumns: [], fatal: "file_too_large" };
  const grid = parseCsv(csv).filter((row) => row.some((cell) => cell.trim() !== ""));
  const header = grid[0];
  if (!header) return { rows: [], unknownColumns: [], fatal: "file_empty" };
  if (widestRow(grid) > MAX_IMPORT_COLUMNS)
    return { rows: [], unknownColumns: [], fatal: "too_many_columns" };
  if (grid.length - 1 > MAX_IMPORT_ROWS)
    return { rows: [], unknownColumns: [], fatal: "too_many_rows" };
  // Cheaper than the per-field length caps the editor's own schema applies, and
  // it reaches every free-text column at once — a restore is not the place to
  // discover that one shop's `dive_plan` is a megabyte.
  if (grid.some((row) => row.some((cell) => cell.length > MAX_IMPORT_CELL_LENGTH)))
    return { rows: [], unknownColumns: [], fatal: "cell_too_long" };

  const known = new Set<string>(DIVE_SITE_IMPORT_COLUMNS);
  const indexes = new Map<Column, number>();
  const unknownColumns: string[] = [];
  header.forEach((raw, index) => {
    const name = normalizeImportKey(raw);
    if (!name) return;
    if (!known.has(name)) {
      unknownColumns.push(raw.trim() || name);
      return;
    }
    // First wins on a duplicated column, the way every other reader here does.
    if (!indexes.has(name as Column)) indexes.set(name as Column, index);
  });
  if (unknownColumns.length > 0) return { rows: [], unknownColumns, fatal: "unknown_columns" };
  if (!indexes.has("name")) return { rows: [], unknownColumns, fatal: "no_name_column" };

  const read = (cells: string[], column: Column): string | null => {
    const index = indexes.get(column);
    return index === undefined ? null : text(readCell(cells[index]));
  };

  const rows = grid.slice(1).map((cells, index): PreparedDiveSiteImportRow => {
    const issues: string[] = [];
    const name = read(cells, "name");
    if (!name) issues.push("missing_name");

    const latitude = finiteNumber(read(cells, "forecast_latitude"));
    const longitude = finiteNumber(read(cells, "forecast_longitude"));
    if (latitude !== null && (latitude < -90 || latitude > 90)) issues.push("invalid_latitude");
    if (longitude !== null && (longitude < -180 || longitude > 180))
      issues.push("invalid_longitude");

    // **The bounds the editor's own schema applies**, so a restore cannot write
    // a site the form would have refused (security review, issue #1771). Both
    // drive what a diver reads on a briefing, and the depth one is
    // safety-adjacent.
    const maxDepthMeters = finiteNumber(read(cells, "max_depth_meters"));
    if (
      maxDepthMeters !== null &&
      (maxDepthMeters <= 0 || maxDepthMeters > MAX_ENTERED_DEPTH_METERS)
    )
      issues.push("invalid_max_depth");
    // The shallow end of a range needs the deep end and cannot sit below it, the
    // pair the table's CHECK holds; a row breaking it would fail the whole import.
    const depthMinMeters = finiteNumber(read(cells, "depth_min_meters"));
    if (
      depthMinMeters !== null &&
      (depthMinMeters < 0 || maxDepthMeters === null || depthMinMeters > maxDepthMeters)
    )
      issues.push("invalid_min_depth");
    const bottomTimeRaw = read(cells, "expected_bottom_time_minutes");
    const expectedBottomTimeMinutes = finiteNumber(bottomTimeRaw);
    if (
      bottomTimeRaw !== null &&
      (expectedBottomTimeMinutes === null ||
        !Number.isInteger(expectedBottomTimeMinutes) ||
        expectedBottomTimeMinutes < DOCK_DAY_LIMITS.bottomTimeMinutes.min ||
        expectedBottomTimeMinutes > DOCK_DAY_LIMITS.bottomTimeMinutes.max)
    )
      issues.push("invalid_bottom_time");

    const zoomRaw = read(cells, "route_zoom");
    // `parseRouteZoom` clamps into the range the map can actually render; a
    // value outside it is a file describing a frame that does not exist, so the
    // row says so rather than being quietly moved to the nearest one.
    const routeZoom = zoomRaw === null ? null : parseRouteZoom(zoomRaw);
    if (zoomRaw !== null && routeZoom !== Number(zoomRaw)) issues.push("invalid_route_zoom");

    // **A drawn route is all four columns or none.** The waypoints are
    // positions on a frame at a zoom, so restoring them without it draws a line
    // over the wrong water — which is a briefing saying something false rather
    // than saying nothing.
    const route = shapedRoutePoints(read(cells, "route_points"));
    if (!route.kept) issues.push("invalid_route_points");
    const points = route.points;
    if (points && points.length > 0 && routeZoom === null) issues.push("route_without_zoom");

    const shaped = shapedLandmarks(read(cells, "landmarks"), ownedPhotoUrls);
    if (!shaped.kept) issues.push("invalid_landmarks");
    const parsedLandmarks = shaped.landmarks;

    const imagesRaw = read(cells, "image_urls");
    const listed = stringArray(jsonArray(imagesRaw));
    // Every gallery entry has to be ours, and there is a limit on how many the
    // editor will hold — a restore that wrote seven would leave a site the form
    // cannot save.
    const imageUrls = listed
      ?.map((url) => managedImageUrl(url, ownedPhotoUrls))
      .filter((url): url is string => url !== null);
    if (imagesRaw !== null && (listed === null || imageUrls?.length !== listed.length))
      issues.push("invalid_image_urls");
    if (imageUrls && imageUrls.length > MAX_SITE_IMAGES) issues.push("too_many_images");

    const difficultyRaw = read(cells, "difficulty_level");
    const difficultyLevel = oneOf(difficultyRaw, DIVE_SITE_DIFFICULTIES);
    if (difficultyRaw !== null && difficultyLevel === null) issues.push("unknown_difficulty");

    const tideRaw = read(cells, "tide_preference");
    const tidePreference = oneOf(tideRaw, TIDE_PREFERENCES);
    if (tideRaw !== null && tidePreference === null) issues.push("unknown_tide_preference");

    // A photo URL that is not ours is dropped, and the row says so rather than
    // quietly restoring a briefing with a missing picture.
    const satelliteRaw = read(cells, "satellite_image_url");
    const routeImageRaw = read(cells, "route_image_url");
    if (satelliteRaw !== null && managedImageUrl(satelliteRaw, ownedPhotoUrls) === null)
      issues.push("foreign_image_url");
    if (routeImageRaw !== null && managedImageUrl(routeImageRaw, ownedPhotoUrls) === null)
      issues.push("foreign_image_url");

    const deletedAt = read(cells, "deleted_at");
    if (deletedAt !== null && Number.isNaN(Date.parse(deletedAt)))
      issues.push("invalid_deleted_at");

    const closure = parseServiceWindow({
      from: read(cells, "closed_from") ?? "",
      until: read(cells, "closed_until") ?? "",
      reason: read(cells, "closure_reason") ?? "",
    });
    if (!closure.ok) issues.push("invalid_closure");

    return {
      rowNumber: index + 2,
      sourceId: read(cells, "id"),
      name: name ?? "",
      description: read(cells, "description"),
      locationName: read(cells, "location_name"),
      difficultyLevel,
      snorkelSuitable: saidFlag(read(cells, "snorkel_suitable")),
      depthRange: read(cells, "depth_range"),
      depthMinMeters,
      maxDepthMeters,
      expectedBottomTimeMinutes,
      currentNote: read(cells, "current_note"),
      divePlan: read(cells, "dive_plan"),
      conservationNote: read(cells, "conservation_note"),
      fitTone: read(cells, "fit_tone"),
      fitNote: read(cells, "fit_note"),
      fieldGuideTipsHeading: read(cells, "field_guide_tips_heading"),
      marineLife: read(cells, "marine_life"),
      marineLifeDescription: read(cells, "marine_life_description"),
      landmarks: parsedLandmarks,
      minimumCertificationLevel: read(cells, "minimum_certification_level"),
      requiredSpecialties: specialties(read(cells, "required_specialties")),
      requiresNitrox:
        read(cells, "requires_nitrox") === null ? null : flag(read(cells, "requires_nitrox")),
      forecastLatitude: latitude,
      forecastLongitude: longitude,
      tideStationId: read(cells, "tide_station_id"),
      tideStationConfirmed: flag(read(cells, "tide_station_confirmed")),
      tidePreference,
      satelliteImageUrl: managedImageUrl(read(cells, "satellite_image_url"), ownedPhotoUrls),
      routeImageUrl: managedImageUrl(read(cells, "route_image_url"), ownedPhotoUrls),
      routePoints: points,
      routeLabel: read(cells, "route_label"),
      routeNote: read(cells, "route_note"),
      routeZoom,
      imageUrls: imageUrls ?? null,
      planningNote: read(cells, "planning_note"),
      closure: closure.ok ? closure.window : null,
      deletedAt,
      issues,
    };
  });

  return { rows, unknownColumns, fatal: null };
}

/**
 * **Reading `dive_site_creatures.csv` back** — the field guide each restored
 * site arrives without otherwise (issue #1841).
 *
 * The same contract as {@link prepareDiveSiteImport}: DiveDay's own file, so an
 * unrecognised column refuses the file rather than being guessed at, and the
 * same four caps bound it. Only three columns are read — `dive_site_id`,
 * `catalog_slug` and `position` — because a row *is* a slug and a position;
 * the name, kind, description, tip and image are DiveDay's own words rendered
 * into the bundle for a person to read (ADR 20260813-marine-life-is-diveday-copy)
 * and are recognised so the file is accepted whole, never written.
 *
 * **A slug DiveDay no longer carries is dropped, and the row says so**
 * (`unknown_species`). Keeping it is not an option: a species outside
 * `MARINE_LIFE_CATALOG` has no words in any locale, so nothing could render
 * it. Refusing the whole site's guide over it would lose every species that
 * *can* render for the sake of one that cannot. A counted drop keeps the rest
 * and tells the staffer one went — the silent drop is the version this
 * replaces.
 */
export const DIVE_SITE_CREATURE_IMPORT_COLUMNS = [
  "id",
  "dive_site_id",
  "dive_site_name",
  "position",
  "name",
  "kind",
  "description",
  "preparation_tip",
  "image_url",
  "catalog_slug",
] as const;

type CreatureColumn = (typeof DIVE_SITE_CREATURE_IMPORT_COLUMNS)[number];

export type PreparedDiveSiteCreatureRow = {
  /** 1-based, counting the header. */
  rowNumber: number;
  /** The bundle's site id: a key into the sites file, never a value written. */
  diveSiteId: string | null;
  catalogSlug: MarineLifeSlug | null;
  position: number | null;
  /** Why this row will be skipped, or empty if it will not be. */
  issues: string[];
};

export type PreparedDiveSiteCreaturesImport = {
  rows: PreparedDiveSiteCreatureRow[];
  unknownColumns: string[];
  fatal: PreparedDiveSiteImport["fatal"] | "no_slug_column" | null;
};

/**
 * Whether a file's header is the field-guide file's rather than the sites
 * file's. The two arrive in one upload (one bundle, one import — a shop asked
 * to run two imports in order will run them in the wrong one), so the action
 * tells them apart by what they carry, not by what the shop named them.
 */
export function isDiveSiteCreaturesCsv(csv: string): boolean {
  const header = parseCsv(csv.slice(0, 4096))[0] ?? [];
  const names = new Set(header.map(normalizeImportKey));
  return names.has("catalog_slug") && names.has("dive_site_id");
}

export function prepareDiveSiteCreaturesImport(csv: string): PreparedDiveSiteCreaturesImport {
  // The caps the sites half and the contacts importer enforce, for the same
  // reason: a restore is one server action against a shared database, and a
  // file of bare rows is the whole attack.
  if (new TextEncoder().encode(csv).length > MAX_IMPORT_BYTES)
    return { rows: [], unknownColumns: [], fatal: "file_too_large" };
  const grid = parseCsv(csv).filter((row) => row.some((cell) => cell.trim() !== ""));
  const header = grid[0];
  if (!header) return { rows: [], unknownColumns: [], fatal: "file_empty" };
  if (widestRow(grid) > MAX_IMPORT_COLUMNS)
    return { rows: [], unknownColumns: [], fatal: "too_many_columns" };
  if (grid.length - 1 > MAX_IMPORT_ROWS)
    return { rows: [], unknownColumns: [], fatal: "too_many_rows" };
  if (grid.some((row) => row.some((cell) => cell.length > MAX_IMPORT_CELL_LENGTH)))
    return { rows: [], unknownColumns: [], fatal: "cell_too_long" };

  const known = new Set<string>(DIVE_SITE_CREATURE_IMPORT_COLUMNS);
  const indexes = new Map<CreatureColumn, number>();
  const unknownColumns: string[] = [];
  header.forEach((raw, index) => {
    const name = normalizeImportKey(raw);
    if (!name) return;
    if (!known.has(name)) {
      unknownColumns.push(raw.trim() || name);
      return;
    }
    if (!indexes.has(name as CreatureColumn)) indexes.set(name as CreatureColumn, index);
  });
  if (unknownColumns.length > 0) return { rows: [], unknownColumns, fatal: "unknown_columns" };
  if (!indexes.has("catalog_slug") || !indexes.has("dive_site_id"))
    return { rows: [], unknownColumns, fatal: "no_slug_column" };

  const read = (cells: string[], column: CreatureColumn): string | null => {
    const index = indexes.get(column);
    return index === undefined ? null : text(readCell(cells[index]));
  };

  const rows = grid.slice(1).map((cells, index): PreparedDiveSiteCreatureRow => {
    const issues: string[] = [];
    const diveSiteId = read(cells, "dive_site_id");
    if (!diveSiteId) issues.push("missing_dive_site_id");
    const slug = read(cells, "catalog_slug");
    const catalogSlug = slug && isMarineLifeSlug(slug) ? slug : null;
    if (!catalogSlug) issues.push("unknown_species");
    const positionRaw = read(cells, "position");
    const position = finiteNumber(positionRaw);
    if (positionRaw !== null && (position === null || !Number.isInteger(position) || position < 0))
      issues.push("invalid_position");
    return {
      rowNumber: index + 2,
      diveSiteId,
      catalogSlug,
      position: position !== null && Number.isInteger(position) && position >= 0 ? position : null,
      issues,
    };
  });

  return { rows, unknownColumns, fatal: null };
}
