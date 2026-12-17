import { describe, expect, it, vi } from "vitest";
import { awsAddressLookupProvider } from "./address-lookup-aws";

const config = { region: "us-east-1", accessKeyId: "AKIA_EXAMPLE", secretAccessKey: "secret" };

function clientReturning(response: unknown) {
  return { send: vi.fn().mockResolvedValue(response) };
}

const CORE_ADDRESS = {
  Label: "102 Ocean Drive, Key Largo, FL 33037, United States",
  AddressNumber: "102",
  Street: "Ocean Drive",
  Locality: "Key Largo",
  Region: { Code: "FL", Name: "Florida" },
  PostalCode: "33037",
  Country: { Code2: "US" },
};

/** A plain address row: the title *is* the address line. */
const fullResult = {
  Title: "102 Ocean Drive, Key Largo, FL 33037, United States",
  SuggestResultItemType: "Place",
  Place: { PlaceId: "place-1", Address: CORE_ADDRESS },
};

/** A business row: the title is the shop's name, the address sits beneath it. */
const businessResult = {
  Title: "Rainbow Reef Dive Center",
  SuggestResultItemType: "Place",
  Place: { PlaceId: "poi-1", PlaceType: "PointOfInterest", Address: CORE_ADDRESS },
};

const withAddress = (address: Record<string, unknown>) => ({
  ...fullResult,
  Place: { ...fullResult.Place, Address: address },
});

describe("Amazon Location address suggestions", () => {
  it("maps a result into a pickable suggestion with the five columns filled", async () => {
    const client = clientReturning({ ResultItems: [fullResult] });
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");

    expect(result).toEqual({
      status: "ok",
      suggestions: [
        {
          id: "place-1",
          label: "102 Ocean Drive, Key Largo, FL 33037, United States",
          detail: undefined,
          address: {
            addressStreet: "102 Ocean Drive",
            addressLocality: "Key Largo",
            addressRegion: "FL",
            addressPostalCode: "33037",
            addressCountry: "US",
            latitude: null,
            longitude: null,
          },
        },
      ],
    });
  });

  /** A shop recalls its own name faster than its postcode, so a business search by name matters most. */
  it("finds a business by name, and keeps its name and its street apart", async () => {
    const client = clientReturning({ ResultItems: [businessResult] });
    const result = await awsAddressLookupProvider(config, { client }).suggest("Rainbow Reef");

    expect(result.status === "ok" && result.suggestions[0]).toEqual({
      id: "poi-1",
      label: "Rainbow Reef Dive Center",
      // The only thing that tells one franchise location from the next.
      detail: "102 Ocean Drive, Key Largo, FL 33037, United States",
      address: {
        addressStreet: "102 Ocean Drive",
        addressLocality: "Key Largo",
        addressRegion: "FL",
        addressPostalCode: "33037",
        addressCountry: "US",
        latitude: null,
        longitude: null,
      },
    });
  });

  it("asks the operation that answers places, not the one that only completes addresses", async () => {
    // `Autocomplete` cannot return a point of interest at all.
    const client = clientReturning({ ResultItems: [] });
    await awsAddressLookupProvider(config, { client }).suggest("Rainbow Reef");
    expect(client.send.mock.calls[0][0].constructor.name).toBe("SuggestCommand");
  });

  /** A mocked client accepts any request, so these assert AWS's documented ranges, not the code's own choice. */
  it("sends no request parameter outside the range AWS documents for it", async () => {
    const client = clientReturning({ ResultItems: [] });
    await awsAddressLookupProvider(config, { client }).suggest("Rainbow Reef Dive Center");
    const input = (client.send.mock.calls[0][0] as { input: Record<string, unknown> }).input;

    // MaxResults: "Valid Range: Minimum value of 1. Maximum value of 100."
    expect(input.MaxResults).toBeGreaterThanOrEqual(1);
    expect(input.MaxResults).toBeLessThanOrEqual(100);
    // QueryText: "Length Constraints: Minimum length of 1. Maximum length of 200."
    expect(String(input.QueryText).length).toBeGreaterThanOrEqual(1);
    expect(String(input.QueryText).length).toBeLessThanOrEqual(200);
    // AdditionalFeatures: "Minimum number of 1 item. Maximum number of 5 items."
    expect((input.AdditionalFeatures as string[]).length).toBeGreaterThanOrEqual(1);
    expect((input.AdditionalFeatures as string[]).length).toBeLessThanOrEqual(5);
    // MaxQueryRefinements is 1..10, and this adapter never reads `QueryRefinements`, so it sends none.
    expect(input.MaxQueryRefinements).toBeUndefined();
  });

  /**
   * `Suggest` refuses a request with none of `BiasPosition`, `Filter.BoundingBox` or
   * `Filter.Circle`, though the API reference marks each optional.
   */
  it("ranks around the shop's own water when it knows where that is", async () => {
    const client = clientReturning({ ResultItems: [] });
    await awsAddressLookupProvider(config, { client }).suggest("Rainbow Reef", {
      bias: { longitude: -80.4, latitude: 25.0117 },
    });
    const input = (client.send.mock.calls[0][0] as { input: Record<string, unknown> }).input;
    // `[lng, lat]`, in that order — the reverse is a valid pair of numbers and
    // a different hemisphere.
    expect(input.BiasPosition).toEqual([-80.4, 25.0117]);
    // Mutually exclusive with the bias, so exactly one of them travels.
    expect(input.Filter).toBeUndefined();
  });

  it("searches the whole globe rather than nowhere when it has no anchor", async () => {
    const client = clientReturning({ ResultItems: [] });
    await awsAddressLookupProvider(config, { client }).suggest("Rainbow Reef");
    const input = (client.send.mock.calls[0][0] as { input: Record<string, unknown> }).input;
    expect(input.BiasPosition).toBeUndefined();
    expect(input.Filter).toEqual({ BoundingBox: [-180, -90, 180, 90] });
  });

  it("always sends one of the two anchors, whether or not it has a position", async () => {
    for (const bias of [null, { longitude: -80.4, latitude: 25.0117 }]) {
      const client = clientReturning({ ResultItems: [] });
      await awsAddressLookupProvider(config, { client }).suggest("Rainbow Reef", { bias });
      const input = (client.send.mock.calls[0][0] as { input: Record<string, unknown> }).input;
      const anchors = [
        input.BiasPosition,
        (input.Filter as { BoundingBox?: unknown })?.BoundingBox,
        (input.Filter as { Circle?: unknown })?.Circle,
      ].filter((anchor) => anchor !== undefined);
      expect(anchors).toHaveLength(1);
    }
  });

  it("never confines results to one country", async () => {
    // The box is most used to change an address, so it must not filter by the saved country.
    const client = clientReturning({ ResultItems: [] });
    await awsAddressLookupProvider(config, { client }).suggest("Barefoot Dive Center", {
      bias: { longitude: -80.4, latitude: 25.0117 },
    });
    const input = (client.send.mock.calls[0][0] as { input: Record<string, unknown> }).input;
    expect(input.BiasPosition).toEqual([-80.4, 25.0117]);
    expect(input.Filter).toBeUndefined();
  });

  it("never spends a request the query is too long for", async () => {
    // The 200-character bound above is AWS's own `QueryText` limit, so a query
    // past it is a guaranteed `ValidationException` rather than a big bill.
    const client = clientReturning({ ResultItems: [] });
    const result = await awsAddressLookupProvider(config, { client }).suggest("x".repeat(201));
    expect(result).toEqual({ status: "too_short" });
    expect(client.send).not.toHaveBeenCalled();
  });

  it("drops a query-refinement row that arrives anyway", async () => {
    const client = clientReturning({
      ResultItems: [
        { Title: "dive shops near me", SuggestResultItemType: "Query", Query: { QueryId: "q1" } },
        businessResult,
      ],
    });
    const result = await awsAddressLookupProvider(config, { client }).suggest("dive shop");
    expect(result.status === "ok" && result.suggestions.map((s) => s.id)).toEqual(["poi-1"]);
  });

  it("prefers the short region code, which is what fits a one-line address", async () => {
    const client = clientReturning({
      ResultItems: [withAddress({ ...CORE_ADDRESS, Region: { Name: "Florida" } })],
    });
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    expect(result.status === "ok" && result.suggestions[0].address.addressRegion).toBe("Florida");
  });

  it("falls back to the district when a place carries no locality", async () => {
    // Inside a big city the town a diver would post a letter to often lands in
    // `District` rather than `Locality`.
    const client = clientReturning({
      ResultItems: [withAddress({ ...CORE_ADDRESS, Locality: undefined, District: "Brooklyn" })],
    });
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    expect(result.status === "ok" && result.suggestions[0].address.addressLocality).toBe(
      "Brooklyn",
    );
  });

  it("drops a result with nothing to key or read, rather than rendering a blank row", async () => {
    const client = clientReturning({
      ResultItems: [
        { Title: "no id", SuggestResultItemType: "Place", Place: { Address: CORE_ADDRESS } },
        { SuggestResultItemType: "Place", Place: { PlaceId: "p", Address: CORE_ADDRESS } },
      ],
    });
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    expect(result).toEqual({ status: "ok", suggestions: [] });
  });

  it("never spends a request on a query too short to mean anything", async () => {
    const client = clientReturning({ ResultItems: [fullResult] });
    const result = await awsAddressLookupProvider(config, { client }).suggest("10");
    expect(result).toEqual({ status: "too_short" });
    expect(client.send).not.toHaveBeenCalled();
  });

  it("degrades rather than throwing when the geocoder is down", async () => {
    // A geocoder being unavailable must never take the settings page with it:
    // the card says so and the shop's stored address is left alone.
    const client = { send: vi.fn().mockRejectedValue(new Error("boom")) };
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    expect(result).toEqual({ status: "failed", reason: "unknown" });
  });

  it("names the deployment mistake behind a failure instead of swallowing it", async () => {
    const denied = Object.assign(new Error("nope"), {
      name: "AccessDeniedException",
      $metadata: { httpStatusCode: 403 },
    });
    const client = { send: vi.fn().mockRejectedValue(denied) };
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    expect(result).toEqual({ status: "failed", reason: "denied" });
  });

  it("reads a host that never resolved — a region that does not serve the API — as unreachable", async () => {
    const unresolved = Object.assign(
      new Error("getaddrinfo ENOTFOUND geo-places.example.amazonaws.com"),
      { code: "ENOTFOUND" },
    );
    const client = { send: vi.fn().mockRejectedValue(unresolved) };
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    expect(result).toEqual({ status: "failed", reason: "unreachable" });
  });

  it("hands an AWS throttle to the resting state, not to the dead end", async () => {
    // Spending the provider's budget is the same temporary thing as spending
    // DiveDay's own, and the card already has words for it.
    const throttled = Object.assign(new Error("slow down"), {
      name: "ThrottlingException",
      $metadata: { httpStatusCode: 400 },
    });
    const client = { send: vi.fn().mockRejectedValue(throttled) };
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    expect(result).toEqual({ status: "rate_limited" });
  });

  it("names the request field AWS refused, so a malformed request isn't just 'rejected'", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const invalid = Object.assign(new Error("1 validation error detected"), {
      name: "ValidationException",
      Reason: "FieldValidationFailed",
      FieldList: [
        { Name: "MaxQueryRefinements", Message: "Member must be greater than or equal to 1" },
      ],
      $metadata: { httpStatusCode: 400 },
    });
    const client = { send: vi.fn().mockRejectedValue(invalid) };
    await awsAddressLookupProvider(config, { client }).suggest("Rainbow Reef");

    const line = warn.mock.calls.at(-1)?.[0] as string;
    expect(line).toContain("FieldValidationFailed");
    expect(line).toContain("MaxQueryRefinements");
    warn.mockRestore();
  });

  it("logs the refused field's name but never AWS's message about it", async () => {
    // `Message` is prose AWS composes around the value it rejected, and for
    // `QueryText` that value is the shop's partly-typed business address.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const invalid = Object.assign(new Error("1 validation error detected"), {
      name: "ValidationException",
      Reason: "FieldValidationFailed",
      FieldList: [{ Name: "QueryText", Message: "Invalid value: 102 Ocean Drive, Key Largo" }],
      $metadata: { httpStatusCode: 400 },
    });
    const client = { send: vi.fn().mockRejectedValue(invalid) };
    await awsAddressLookupProvider(config, { client }).suggest("102 Ocean Drive");

    const line = warn.mock.calls.at(-1)?.[0] as string;
    expect(line).toContain("QueryText");
    expect(line).not.toContain("Ocean");
    warn.mockRestore();
  });

  it("never lets the query back out through the log line", async () => {
    // An AWS error can echo the query, and the query is a partial business
    // address: the shape goes to the log, the message never does.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const echoing = Object.assign(new Error("Invalid QueryText: 102 Ocean Drive, Key Largo"), {
      name: "ValidationException",
      $metadata: { httpStatusCode: 400 },
    });
    const client = { send: vi.fn().mockRejectedValue(echoing) };
    await awsAddressLookupProvider(config, { client }).suggest("102 Ocean Drive");

    const line = warn.mock.calls.at(-1)?.[0] as string;
    expect(line).toContain('"event":"address_lookup.failed"');
    expect(line).toContain('"reason":"rejected"');
    expect(line).not.toContain("Ocean");
    warn.mockRestore();
  });

  it("asks for a pickable list, not a catalog, and sends the trimmed query", async () => {
    const client = clientReturning({ ResultItems: [] });
    await awsAddressLookupProvider(config, { client }).suggest("  102 Ocean  ");
    const command = client.send.mock.calls[0][0] as { input: Record<string, unknown> };
    expect(command.input.QueryText).toBe("102 Ocean");
    expect(command.input.MaxResults).toBe(5);
  });

  it("asks for the structured address breakdown, which the API withholds by default", async () => {
    // `Address` holds only a `Label` unless `AdditionalFeatures: ["Core"]` is asked for.
    const client = clientReturning({ ResultItems: [] });
    await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    const command = client.send.mock.calls[0][0] as { input: Record<string, unknown> };
    expect(command.input.AdditionalFeatures).toEqual(["Core"]);
  });

  it("drops a label-only result rather than offering one that wipes the address", async () => {
    // What a response looks like when the breakdown is missing: readable in the
    // list, and an emptied address the moment it is picked, because a pick
    // replaces every column and saves.
    const client = clientReturning({
      ResultItems: [
        {
          Title: "Key Largo, FL, United States",
          SuggestResultItemType: "Place",
          Place: { PlaceId: "label-only", Address: { Label: "Key Largo, FL, United States" } },
        },
        fullResult,
      ],
    });
    const result = await awsAddressLookupProvider(config, { client }).suggest("Key Largo");
    expect(result.status === "ok" && result.suggestions.map((s) => s.id)).toEqual(["place-1"]);
  });

  it("refuses a result whose country is not an ISO alpha-2 code, rather than saving it without one", async () => {
    // A pick replaces and saves the whole address, so a row whose country cannot
    // be held is refused as a whole: no partial address is offered.
    const client = clientReturning({
      ResultItems: [
        {
          ...fullResult,
          Place: { PlaceId: "alpha-3", Address: { ...CORE_ADDRESS, Country: { Code2: "USA" } } },
        },
        {
          ...fullResult,
          Place: { PlaceId: "no-country", Address: { ...CORE_ADDRESS, Country: undefined } },
        },
        fullResult,
      ],
    });
    const result = await awsAddressLookupProvider(config, { client }).suggest("102 Ocean");
    expect(result.status === "ok" && result.suggestions.map((s) => s.id)).toEqual(["place-1"]);
  });
});
