import { expect, it } from "vitest";
import { primaryLanguage } from "./primary-language";

it.each([
  ["es-ES", "es"],
  ["zh-Hant-TW", "zh"],
  ["en", "en"],
  ["", ""],
])("reads the language of %j as %j", (tag, language) => {
  expect(primaryLanguage(tag)).toBe(language);
});
