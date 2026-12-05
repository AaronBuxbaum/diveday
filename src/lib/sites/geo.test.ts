import { describe, expect, it } from "vitest";
import { distanceKm } from "./geo";

const CARYSFORT = { latitude: 25.2217, longitude: -80.2117 };
const VACA_KEY = { latitude: 24.711, longitude: -81.1065 };

describe("distanceKm", () => {
  it("measures the Keys to within a kilometer", () => {
    expect(distanceKm(CARYSFORT, { latitude: 25.0117, longitude: -80.3764 })).toBeCloseTo(28.6, 0);
    expect(distanceKm(CARYSFORT, VACA_KEY)).toBeCloseTo(106.6, 0);
    expect(distanceKm(CARYSFORT, CARYSFORT)).toBe(0);
  });
});
