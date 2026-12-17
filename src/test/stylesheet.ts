import { readFileSync } from "node:fs";
import path from "node:path";
import { withoutCssComments } from "../../scripts/stylesheet.mjs";

export {
  baseLayerRules,
  declarations,
  topLevelBlocks,
  unlayeredRules,
} from "../../scripts/stylesheet.mjs";

/** The app's stylesheet with its comments stripped. */
export function readGlobalsCss(): string {
  return withoutCssComments(
    readFileSync(path.join(import.meta.dirname, "..", "app", "globals.css"), "utf8"),
  );
}
