import { GeoPlacesClient, SuggestCommand } from "@aws-sdk/client-geo-places";
import { log } from "@/lib/platform/log";
import {
  ADDRESS_SUGGESTION_LIMIT,
  type AddressLookupConfig,
  type AddressLookupProvider,
  type AddressLookupResult,
  classifyLookupError,
  hasAddressParts,
  isLookupWorthy,
  type LookupContext,
  type PlaceSuggestion,
  toShopAddressFields,
  WORLD_BOUNDING_BOX,
} from "@/lib/shop-setup/address-lookup";

/**
 * Address suggestions from Amazon Location Service (ADR 20260804-aws-location-address-lookup, amended by ADR 20260811-address-is-one-search-box). Server-side, so the SigV4 credentials never reach the browser and only an authorized session spends the budget.
 * `Suggest`, not `Autocomplete`: only `Suggest` finds a business by name, which is how a shop owner searches for itself.
 */
type GeoPlacesLike = { send: (command: SuggestCommand) => Promise<unknown> };

/** Field names and the `Reason` enum only: AWS's per-field `Message` can echo the shop's typed address, which this log may not carry. */
function validationDetail(reason: unknown, fieldList: unknown): string | null {
  const fields = Array.isArray(fieldList)
    ? fieldList
        .map((field) => (field as { Name?: unknown })?.Name)
        .filter((fieldName): fieldName is string => typeof fieldName === "string")
    : [];
  const why = typeof reason === "string" ? reason : null;
  if (!why && fields.length === 0) return null;
  return [why, fields.join(",")].filter(Boolean).join(" ");
}

export function awsAddressLookupProvider(
  config: AddressLookupConfig,
  options: { client?: GeoPlacesLike } = {},
): AddressLookupProvider {
  const client: GeoPlacesLike =
    options.client ??
    new GeoPlacesClient({
      region: config.region,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });

  return {
    async suggest(query: string, context: LookupContext = {}): Promise<AddressLookupResult> {
      const { bias } = context;
      // A property of the lookup, not of one caller: no billed request on two characters.
      if (!isLookupWorthy(query)) return { status: "too_short" };
      try {
        const response = (await client.send(
          new SuggestCommand({
            QueryText: query.trim(),
            // Exactly one anchor: `Suggest` refuses a request with none (despite "Required: No") and they are mutually exclusive. A known position only ranks; the world box is the fallback (`WORLD_BOUNDING_BOX`).
            ...(bias ? { BiasPosition: [bias.longitude, bias.latitude] } : {}),
            ...(bias ? {} : { Filter: { BoundingBox: [...WORLD_BOUNDING_BOX] } }),
            // 1..100. AWS answers an out-of-range value with a flat `ValidationException`, killing the feature.
            MaxResults: ADDRESS_SUGGESTION_LIMIT,
            // `MaxQueryRefinements` is not sent: its range is 1..10, and `0` made every request fail; a mocked client could not catch it. The `Place.PlaceId` filter below keeps unpickable rows out.

            // Not optional: without `Core`, `Address` holds only a `Label`, and a pick replaces the whole address with empty fields.
            AdditionalFeatures: ["Core"],
          }),
        )) as {
          ResultItems?: {
            Title?: string;
            SuggestResultItemType?: string;
            Place?: {
              PlaceId?: string;
              Address?: {
                Label?: string;
                AddressNumber?: string;
                Street?: string;
                Locality?: string;
                District?: string;
                Region?: { Code?: string; Name?: string };
                PostalCode?: string;
                Country?: { Code2?: string };
              };
              Position?: number[];
            };
          }[];
        };
        const suggestions: PlaceSuggestion[] = (response.ResultItems ?? []).flatMap((item) => {
          const place = item.Place;
          // A row with no place (a refinement) is not pickable.
          if (!place?.PlaceId || !item.Title) return [];
          const address = toShopAddressFields({
            streetNumber: place.Address?.AddressNumber,
            street: place.Address?.Street,
            // Big cities swap `Locality` and `District`; the first non-empty is the postal town.
            locality: place.Address?.Locality || place.Address?.District,
            // The short code ("FL") where there is one.
            region: place.Address?.Region?.Code || place.Address?.Region?.Name,
            postalCode: place.Address?.PostalCode,
            countryCode: place.Address?.Country?.Code2,
            latitude: place.Position?.[1],
            longitude: place.Position?.[0],
          });
          // A label-only result would wipe the shop's address when picked, so it is dropped; so is a country that is not ISO alpha-2.
          if (!address || !hasAddressParts(address)) return [];
          // For a business, the label (its street) tells franchise locations apart; for an address it repeats the title.
          const label = place.Address?.Label?.trim();
          return [
            {
              id: place.PlaceId,
              label: item.Title,
              detail: label && label !== item.Title ? label : undefined,
              address,
            },
          ];
        });
        return { status: "ok", suggestions };
      } catch (error) {
        // A geocoder outage must not take the settings page with it. Only the error's shape is read (class, transport code, status), never its message: it can echo the query. The classification returns to the caller, the raw shape goes to the log.
        const shape = error as {
          name?: unknown;
          code?: unknown;
          Reason?: unknown;
          FieldList?: unknown;
          $metadata?: { httpStatusCode?: unknown };
        };
        const name = typeof shape?.name === "string" ? shape.name : null;
        const code = typeof shape?.code === "string" ? shape.code : null;
        const status =
          typeof shape?.$metadata?.httpStatusCode === "number"
            ? shape.$metadata.httpStatusCode
            : null;
        const outcome = classifyLookupError({ name, code, status });
        log("address_lookup.failed", "warn", {
          error: name ?? "unknown",
          code,
          status,
          reason: outcome.status === "rate_limited" ? "throttled" : outcome.reason,
          // Field names and the `Reason` enum only, never `Message`, where AWS echoes a rejected `QueryText`. One field name turns a bare "rejected" into a one-line fix.
          validation: validationDetail(shape.Reason, shape.FieldList),
        });
        return outcome;
      }
    },
  };
}
