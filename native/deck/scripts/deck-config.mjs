/**
 * Capacitor reads `capacitor.config.json`, which is generated and ignored:
 * the committed source is `deck.config.json`, so pointing a build at another
 * server (DECK_SERVER_URL) never leaves a local URL in a tracked file.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Writes the generated config from the committed one and returns the start URL it holds. */
export function writeCapacitorConfig(deckDir, serverUrlOverride) {
  const config = JSON.parse(readFileSync(path.join(deckDir, "deck.config.json"), "utf8"));
  const url = serverUrlOverride || config.server.url;
  writeFileSync(
    path.join(deckDir, "capacitor.config.json"),
    `${JSON.stringify({ ...config, server: { ...config.server, url } }, null, 2)}\n`,
  );
  return url;
}
