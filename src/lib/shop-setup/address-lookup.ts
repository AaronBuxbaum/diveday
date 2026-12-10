import { type Environment, liveEnvironment } from "@/lib/platform/env";
/**
 * Looking a shop's address up instead of typing it.
 *
 * The settings address card used to be five free-text boxes, and a shop filling
 * them in by hand got to invent its own spelling of its own town, put the
 * postcode in the region box, and write "USA" where the column wants `US`. That
 * address is published — it feeds the structured data search engines read the
 * shop's venue from — so the cost of a typo is not cosmetic. The boxes are
 * gone: the card is one search box, and picking a place *is* the save (ADR
 * 20260811-address-is-one-search-box).
 *
 * A shop searches for **itself**, by name — "Rainbow Reef Dive Center" — far
 * more readily than it recites its own street address, so the lookup has to
 * answer business names as well as addresses. That is a property of the query,
 * not of the UI, and it is why the adapter calls its provider's place/POI
 * operation rather than its address-completion one.
 *
 * This module is the provider-neutral half: the shape of a suggestion, what
 * counts as a query worth spending a billed request on, and how a looked-up
 * place folds into the five columns. It knows nothing about AWS, HTTP, or
 * React. The adapter lives in `./address-lookup-aws.ts`, behind
 * {@link AddressLookupProvider}, and is imported lazily so an unconfigured
 * deployment never loads an SDK it will not call.
 *
 * Codes and fragments only, never sentences (AGENTS.md: `src/lib` returns
 * codes; the UI picks the words).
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
  /**
   * What the row is called. For a business this is its **name** — "Rainbow Reef
   * Dive Center" — which is what a shop owner types and therefore what they
   * need to recognize in the list.
   */
  label: string;
  /**
   * The address line under the name, when the name is not already an address.
   * A shop's own name matches several franchise locations; the street beneath
   * it is the only thing that tells them apart.
   */
  detail?: string;
  /** The address this row saves when it is picked. */
  address: ShopAddressFields;
};

/**
 * The shortest query worth sending. One or two characters match most of a
 * country and cost a billed request per keystroke to say so.
 */
export const MIN_ADDRESS_QUERY_LENGTH = 3;

/**
 * The longest query accepted. Comfortably past any real address, and short
 * enough that the box can never be used to push a large body at a metered
 * third-party API on the shop's own account.
 */
export const MAX_ADDRESS_QUERY_LENGTH = 200;

/** How many suggestions to ask for — a pickable list, not a catalogue. */
export const ADDRESS_SUGGESTION_LIMIT = 5;

/** Whether a typed query is worth a billed lookup at all. */
export function isLookupWorthy(query: string): boolean {
  const length = query.trim().length;
  return length >= MIN_ADDRESS_QUERY_LENGTH && length <= MAX_ADDRESS_QUERY_LENGTH;
}

/**
 * A structured address from a geocoder, in the shape every provider agrees on.
 * Named for what it means, not for whose API it came from.
 */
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
 * The 249 ISO 3166-1 alpha-2 codes currently assigned, plus `XK` (Kosovo, a
 * user-assigned code that AWS Location returns). A provider's country
 * that is not one of them is refused, not shortened: "USA" cut to two letters
 * is "US" by luck, and "MEX" cut to two is "ME", which is a different country.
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
 * A looked-up place folded into the five columns, or `null` when the provider's
 * country is not an ISO alpha-2 code.
 *
 * A refused country refuses the whole place. Nothing partial is returned, so a
 * pick cannot save the street and town of a place with no country the column
 * can hold.
 *
 * Street number and street name arrive separately and are stored as one line,
 * because that is what the column is and what a diver reads on a business card.
 *
 * Every field falls back to empty rather than being omitted: picking a
 * suggestion *replaces* the whole address, never merges into it. A place with
 * no postcode has to clear the stored postcode, or the shop is left holding
 * half of one address and half of another — which is worse than either.
 *
 * The country is trimmed and upper-cased, then checked against the ISO list;
 * it is never truncated. It is what the settings schema caps at two characters
 * and what the structured data publishes.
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

/**
 * Whether a folded address carries anything at all.
 *
 * Picking a suggestion replaces every one of the five columns *and saves*, so
 * an address with no parts in it is not a thin answer — it is one that wipes
 * the address the shop already had. Adapters use this to drop such a result
 * instead of offering it.
 */
export function hasAddressParts(address: ShopAddressFields): boolean {
  const { latitude, longitude, ...textFields } = address;
  return Object.values(textFields).some((value) => value.length > 0);
}

/**
 * Why a lookup failed, in the only detail coarse enough to hand to a browser.
 *
 * `failed` used to be one opaque word. A deployment holding a credential the
 * geocoder rejects, one whose IAM policy is missing the operation, and one
 * pointed at a region that does not serve the API all produced exactly that
 * word — identical in the box, identical in the network panel, and separable
 * only from a CloudWatch line that nobody reporting the bug can read. So a
 * reproducible outage sat open as a question for days (FU-20260809), and a
 * second report of it arrived carrying the response body `{"status":"failed"}`
 * and no way to act on it.
 *
 * These are **categories**, never the provider's own message: an AWS error can
 * echo the query back, and the query is a partial business address. A category,
 * a transport code and an HTTP status say which of the three cases it is
 * without repeating anything the shop typed.
 *
 * The words a staffer reads do not change with the reason — the boxes below
 * still work and the address still gets typed, which is the only thing the
 * screen has to say. This is for whoever has to fix the deployment.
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
 * The result of asking for suggestions. `not_configured` is a first-class
 * answer, not an error: a deployment with no geocoder credentials is the
 * ordinary local and self-hosted case, and the card falls back to the plain
 * boxes it has always been rather than showing a broken control.
 *
 * `rate_limited` is its own answer for the same reason. It used to collapse
 * into `failed`, so a staffer who had simply spent the hour's request budget
 * read "address lookup isn't available right now" — the same sentence a dead
 * geocoder shows — and concluded the feature was broken rather than resting.
 * That is the state a shop most often meets it in: the budget is per hour and
 * a single hesitant typist can walk through a good share of it.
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

/**
 * Names that mean the credential itself was refused — wrong key, expired key,
 * or a key whose policy does not carry the operation.
 */
const DENIED_PATTERN =
  /accessdenied|unrecognizedclient|invalidsignature|incompletesignature|missingauthentication|expiredtoken|invalidclienttokenid|authfailure|unauthorized|notauthorized/i;

/**
 * Transport codes that mean nothing ever answered. A region that does not serve
 * the API is the loud case: the SDK builds a host out of the region name, and a
 * name no such host exists for fails here rather than at any HTTP status.
 */
const UNREACHABLE_PATTERN =
  /enotfound|eai_again|econnrefused|econnreset|etimedout|epipe|timeouterror|networkingerror|unknownendpoint|networkerror/i;

/**
 * A thrown provider error, sorted into what a person can act on.
 *
 * Provider-neutral on purpose: it takes the three facts every SDK exposes
 * rather than an AWS error, so the adapter stays the only file that knows whose
 * geocoder this is.
 *
 * Throttling comes back as `rate_limited`, not as a failure. The app already
 * has a temporary, self-healing state with its own sentence for exactly this —
 * it was just wired only to DiveDay's own per-staffer limiter, so the
 * provider's identical answer arrived as the dead-end "not available right
 * now" the state exists to avoid.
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
 * Where to look from — a longitude/latitude the provider ranks results around.
 *
 * Not an optimization. Amazon Location's `Suggest` **refuses** a request that
 * carries no geographic anchor at all: with none of `BiasPosition`,
 * `Filter.BoundingBox` or `Filter.Circle` set it answers
 * `ValidationException` naming exactly those three fields, and the API
 * reference marks all three "Required: No". Every example in the developer
 * guide passes a `BiasPosition`; the reference is simply wrong, and it cost a
 * release to find out.
 *
 * A bias only *ranks*, it never excludes (AWS: "It doesn't restrict results,
 * but biases them toward the specified area"), so a coarse anchor is safe and
 * a good one is a real improvement: a shop searching for "Rainbow Reef" means
 * the one near its own boats, not the one in another hemisphere.
 */
export type LookupBias = { longitude: number; latitude: number };

/**
 * The anchor for a shop that has given us nothing to anchor on — a new shop
 * with no dive sites yet.
 *
 * `[westward lng, southern lat, eastward lng, northern lat]`, the whole globe.
 * It exists because *something* must be sent (see {@link LookupBias}) and this
 * is the only honest something: a made-up centre would silently rank a shop's
 * own street below a same-named place near a coordinate nobody chose.
 */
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

/**
 * Credentials for the lookup, or null when the deployment has none.
 *
 * Its own key pair rather than the SES/SNS ones (`SES_AWS_*`, `SNS_AWS_*`),
 * following the same per-service split those already established: the IAM user
 * behind this needs exactly `geo-places:Autocomplete` and nothing else, and
 * sharing a key would hand a mail sender a geocoding budget and vice versa.
 */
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
