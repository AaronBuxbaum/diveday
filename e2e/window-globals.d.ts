export {};

declare global {
  interface Window {
    __englishBodyEverSeen?: string[];
  }
  var chrome: { runtime: { reload(): void } };
  var DiveDayCheckPhases: [number, string][] | undefined;
}
