export type FakeImageResponse = { body: unknown; options: { headers?: Record<string, string> } };

function isFakeImageResponse(value: unknown): value is FakeImageResponse {
  return typeof value === "object" && value !== null && "body" in value && "options" in value;
}

export function fakeImageResponse(value: unknown): FakeImageResponse {
  if (!isFakeImageResponse(value)) throw new Error("the card was not the mocked ImageResponse");
  return value;
}
