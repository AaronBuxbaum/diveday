import { type Environment, liveEnvironment } from "@/lib/platform/env";
/**
 * Looking a shop's address up instead of typing it (ADR
 * 20260811-address-is-one-search-box): the address is published as structured
 * data, so a typo is not cosmetic. A shop searches for itself by name, so the
 * adapter uses the provider's place/POI operation. Provider-neutral; the AWS
 * adapter (`./address-lookup-aws.ts`) is imported lazily. Codes only, never sentences.
 */

/** The five address columns on `shops`, as one value the form round-trips. */
export type ShopAddressFields = {
  addressStreet: string;
  addressLocality: string;
  addressRegion: string;
  addressPostalCode: string;
  /** ISO 3166-1 **alpha-2**, which is what the column stores and schema.org wants. */
  addressCountry: string;
  latitude?: number | null;
  longitude?: number | null;
};

/** One row a staffer can pick from the type-ahead. */
export type PlaceSuggestion = {
  /** The provider's opaque id — never stored, only a React key. */
  id: string;
  /** For a business, its name: what the owner types and must recognize. */
  label: string;
  /** The street under the name; the only thing telling franchise locations apart. */
  detail?: string;
  /** The address this row saves when it is picked. */
  address: ShopAddressFields;
};

/** Shorter queries match most of a country and cost a billed request per keystroke. */
export const MIN_ADDRESS_QUERY_LENGTH = 3;

/** Caps what the box can push at a metered third-party API on the shop's account. */
export const MAX_ADDRESS_QUERY_LENGTH = 200;

/** How many suggestions to ask for — a pickable list, not a catalogue. */
export const ADDRESS_SUGGESTION_LIMIT = 5;

/** Whether a typed query is worth a billed lookup at all. */
export function isLookupWorthy(query: string): boolean {
  const length = query.trim().length;
  return length >= MIN_ADDRESS_QUERY_LENGTH && length <= MAX_ADDRESS_QUERY_LENGTH;
}

export type LookedUpAddress = {
  streetNumber?: string | null;
  street?: string | null;
  locality?: string | null;
  region?: string | null;
  postalCode?: string | null;
  countryCode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

/**
 * ISO 3166-1 alpha-2 codes, plus `XK` (Kosovo) which AWS Location returns. Others
 * are refused, never truncated: "MEX" cut to two is "ME", a different country.
 */
const ISO_3166_ALPHA2 = new Set(
  `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
   BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
   CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ
   DE DJ DK DM DO DZ
   EC EE EG EH ER ES ET
   FI FJ FK FM FO FR
   GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
   HK HM HN HR HT HU
   ID IE IL IM IN IO IQ IR IS IT
   JE JM JO JP
   KE KG KH KI KM KN KP KR KW KY KZ
   LA LB LC LI LK LR LS LT LU LV LY
   MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
   NA NC NE NF NG NI NL NO NP NR NU NZ
   OM
   PA PE PF PG PH PK PL PM PN PR PS PT PW PY
   QA
   RE RO RS RU RW
   SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
   TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
   UA UG UM US UY UZ
   VA VC VE VG VI VN VU
   WF WS
   XK
   YE YT
   ZA ZM ZW`.split(/\s+/),
);

/**
 * A looked-up place folded into the five columns, or `null` (whole place
 * refused) when its country is not ISO alpha-2. Every field falls back to empty:
 * a pick replaces the whole address, never merges, so no half-and-half address.
 */
export function toShopAddressFields(parts: LookedUpAddress): ShopAddressFields | null {
  const addressCountry = (parts.countryCode ?? "").trim().toUpperCase();
  if (!ISO_3166_ALPHA2.has(addressCountry)) return null;
  const street = [parts.streetNumber, parts.street]
    .map((piece) => piece?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
  return {
    addressStreet: street,
    addressLocality: parts.locality?.trim() ?? "",
    addressRegion: parts.region?.trim() ?? "",
    addressPostalCode: parts.postalCode?.trim() ?? "",
    addressCountry,
    latitude: parts.latitude ?? null,
    longitude: parts.longitude ?? null,
  };
}

/** Whether a folded address carries anything: an empty one would wipe the saved address on pick. */
export function hasAddressParts(address: ShopAddressFields): boolean {
  const { latitude, longitude, ...textFields } = address;
  return Object.values(textFields).some((value) => value.length > 0);
}

/**
 * Why a lookup failed, for whoever fixes the deployment. Categories only, never
 * the provider's message: an AWS error can echo the query, a partial business
 * address. The staffer's words do not change with the reason.
 */
export type AddressLookupFailureReason =
  /** The actor no longer holds the settings gate. Nothing to do with the geocoder. */
  | "not_permitted"
  /** Credentials rejected, expired, or missing `geo-places:Autocomplete`. */
  | "denied"
  /** No answer came back at all — most often a region that does not serve the API. */
  | "unreachable"
  /** The provider understood the request and refused it. */
  | "rejected"
  /** Anything else, including the provider's own 5xx. */
  | "unknown";

/**
 * `not_configured` is an answer, not an error: the card falls back to plain
 * boxes. `rate_limited` is its own answer so a spent hourly budget does not
 * read as a broken feature.
 */
export type AddressLookupResult =
  | { status: "ok"; suggestions: PlaceSuggestion[] }
  | { status: "not_configured" }
  | { status: "too_short" }
  | { status: "rate_limited" }
  | { status: "failed"; reason: AddressLookupFailureReason };

/** What an adapter can read off a thrown provider error without reading its message. */
export type LookupErrorShape = {
  /** The exception's class name, e.g. `AccessDeniedException`. */
  name?: string | null;
  /** A transport-level code, e.g. `ENOTFOUND` when a region resolves to nothing. */
  code?: string | null;
  /** The HTTP status the provider answered with, or null when nothing answered. */
  status?: number | null;
};

/** Names and codes that mean "the provider is asking us to slow down". */
const THROTTLE_PATTERN = /throttl|toomanyrequests|requestlimitexceeded|slowdown/i;

/** The credential itself was refused. */
const DENIED_PATTERN =
  /accessdenied|unrecognizedclient|invalidsignature|incompletesignature|missingauthentication|expiredtoken|invalidclienttokenid|authfailure|unauthorized|notauthorized/i;

/** Nothing ever answered (e.g. a region that does not serve the API fails at DNS). */
const UNREACHABLE_PATTERN =
  /enotfound|eai_again|econnrefused|econnreset|etimedout|epipe|timeouterror|networkingerror|unknownendpoint|networkerror/i;

/**
 * A thrown provider error, sorted into what a person can act on, from the three
 * facts every SDK exposes. Throttling is `rate_limited`, not a failure.
 */
export function classifyLookupError(
  shape: LookupErrorShape,
): { status: "rate_limited" } | { status: "failed"; reason: AddressLookupFailureReason } {
  const name = shape.name ?? "";
  const code = shape.code ?? "";
  const status = shape.status ?? null;
  const signature = `${name} ${code}`;

  if (status === 429 || THROTTLE_PATTERN.test(signature)) return { status: "rate_limited" };
  if (status === 401 || status === 403 || DENIED_PATTERN.test(signature)) {
    return { status: "failed", reason: "denied" };
  }
  // A transport code only counts when nothing answered: a provider may attach
  // one to a perfectly ordinary refusal.
  if (status === null && UNREACHABLE_PATTERN.test(signature)) {
    return { status: "failed", reason: "unreachable" };
  }
  if (status !== null && status >= 400 && status < 500) {
    return { status: "failed", reason: "rejected" };
  }
  return { status: "failed", reason: "unknown" };
}

/**
 * Where to look from. Required: Amazon Location's `Suggest` refuses a request
 * with no `BiasPosition`, `BoundingBox` or `Circle`, though the reference marks
 * them optional. A bias only ranks, never excludes.
 */
type LookupBias = { longitude: number; latitude: number };

/** The whole globe, for a shop with nothing to anchor on: a made-up centre would mis-rank its own street. */
export const WORLD_BOUNDING_BOX = [-180, -90, 180, 90] as const;

/** Everything the caller knows about *where* to search, beside the query itself. */
export type LookupContext = {
  /** Where to rank results around. See {@link LookupBias}. */
  bias?: LookupBias | null;
};

export type AddressLookupProvider = {
  suggest(query: string, context?: LookupContext): Promise<AddressLookupResult>;
};

export type AddressLookupConfig = {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
};

/** Credentials for the lookup, or null. Its own key pair, scoped to `geo-places:Autocomplete` only. */
export function addressLookupConfigFromEnvironment(
  env: Environment = liveEnvironment(),
): AddressLookupConfig | null {
  const region = env.PLACES_AWS_REGION?.trim();
  const accessKeyId = env.PLACES_AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.PLACES_AWS_SECRET_ACCESS_KEY?.trim();
  if (!region || !accessKeyId || !secretAccessKey) return null;
  return { region, accessKeyId, secretAccessKey };
}

/** Whether this deployment can look an address up at all. */
export function isAddressLookupConfigured(env: Environment = liveEnvironment()): boolean {
  return addressLookupConfigFromEnvironment(env) !== null;
}
