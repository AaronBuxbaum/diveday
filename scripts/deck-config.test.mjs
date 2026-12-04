import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { writeCapacitorConfig } from "../native/deck/scripts/deck-config.mjs";

const DECK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../native/deck");

function deckCopy() {
  const dir = mkdtempSync(path.join(tmpdir(), "deck-config-"));
  writeFileSync(
    path.join(dir, "deck.config.json"),
    readFileSync(path.join(DECK, "deck.config.json"), "utf8"),
  );
  return dir;
}

describe("the Deck's Capacitor config", () => {
  it("is generated from the committed deck.config.json, which an override never rewrites", () => {
    const dir = deckCopy();
    const committed = readFileSync(path.join(dir, "deck.config.json"), "utf8");
    const url = writeCapacitorConfig(dir, "http://localhost:3000/");
    expect(url).toBe("http://localhost:3000/");
    expect(readFileSync(path.join(dir, "deck.config.json"), "utf8")).toBe(committed);
    const generated = JSON.parse(readFileSync(path.join(dir, "capacitor.config.json"), "utf8"));
    expect(generated.server.url).toBe("http://localhost:3000/");
    expect(generated.appId).toBe(JSON.parse(committed).appId);
  });

  it("starts at production without an override", () => {
    const dir = deckCopy();
    expect(writeCapacitorConfig(dir, undefined)).toBe("https://www.dive.day/shop");
    expect(
      JSON.parse(readFileSync(path.join(dir, "capacitor.config.json"), "utf8")).server.url,
    ).toBe("https://www.dive.day/shop");
  });

  it("is ignored by git and not committed", () => {
    expect(readFileSync(path.join(DECK, ".gitignore"), "utf8").split("\n")).toContain(
      "capacitor.config.json",
    );
    expect(existsSync(path.join(DECK, "capacitor.config.json"))).toBe(false);
  });
});
