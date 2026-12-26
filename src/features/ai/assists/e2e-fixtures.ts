import { RECAP_LINE_SYSTEM } from "@/features/after-the-dive/recap-line";
import { recapLineFixture } from "@/features/after-the-dive/recap-line-fixtures";
import { REVIEW_FLAGS_SYSTEM, reviewFlagsFixture } from "@/features/after-the-dive/review-flags";
import { REVIEW_THEMES_SYSTEM, reviewThemesFixture } from "@/features/after-the-dive/review-themes";
import { DESCRIPTION_DRAFT_SYSTEM, descriptionDraftFixture } from "@/features/ai/description-draft";
import { CERT_SCAN_SYSTEM, certScanFixture } from "@/features/certifications/cert-scan";
import { BENCH_NOTE_SYSTEM } from "@/features/gear/bench-note";
import { benchNoteFixture } from "@/features/gear/bench-note-fixtures";
import { RENTAL_NOTE_SYSTEM, rentalNoteFixture } from "@/features/gear/rental-note";
import { SAME_PERSON_SYSTEM, samePersonFixture } from "@/features/people/same-person";
import { MONDAY_READ_SYSTEM, mondayReadFixture } from "@/features/reports/monday-summary";
import { SITE_BRIEF_SYSTEM, siteBriefFixture } from "@/features/sites/site-brief";
import { SHOP_TRANSLATE_SYSTEM, shopTranslateFixture } from "@/lib/ai/assists/shop-translate";
import type { ClaudeMessage, ClaudeProvider, ClaudeRequest } from "@/lib/ai/claude/provider";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import { FRONT_FIXTURES } from "./front-fixtures";

/**
 * **A canned Claude for the browser fleet**, so an assist's surface can be
 * photographed. The fleet runs with `DIVEDAY_DISABLE_EXTERNAL_HTTP=1` and no
 * key, so every assist is dark there by the
 * seam's own rules. A spec arms one private shop through
 * the `claudeAssists` fact (`/api/test/shop`); for that shop alone the assists answer from the
 * fixtures below, chosen by the feature's fixed instructions.
 *
 * Never in a real deployment: `e2eClaudeFixtureProvider` answers null unless
 * the harness flag is set and no real database is configured, the same
 * predicate `/api/test/*` routes hold (`src/features/platform/e2e-test-routes/rules.ts`), and the
 * arming route also takes the harness bearer secret.
 */

const FIXTURES: ReadonlyMap<string, (request: ClaudeRequest) => unknown> = new Map<
  string,
  (request: ClaudeRequest) => unknown
>([
  [CERT_SCAN_SYSTEM, certScanFixture],
  [RENTAL_NOTE_SYSTEM, rentalNoteFixture],
  [SAME_PERSON_SYSTEM, samePersonFixture],
  [REVIEW_FLAGS_SYSTEM, reviewFlagsFixture],
  [REVIEW_THEMES_SYSTEM, reviewThemesFixture],
  [MONDAY_READ_SYSTEM, mondayReadFixture],
  [DESCRIPTION_DRAFT_SYSTEM, descriptionDraftFixture],
  [SHOP_TRANSLATE_SYSTEM, shopTranslateFixture],
  [SITE_BRIEF_SYSTEM, siteBriefFixture],
  [RECAP_LINE_SYSTEM, recapLineFixture],
  [BENCH_NOTE_SYSTEM, benchNoteFixture],
  ...FRONT_FIXTURES,
]);

function systemText(request: ClaudeRequest): string {
  const system = request.system;
  if (typeof system === "string") return system;
  return system?.[0]?.text ?? "";
}

/** The fixture answer for one request, shaped as the API answers. */
function fixtureMessage(request: ClaudeRequest): ClaudeMessage {
  const answer = FIXTURES.get(systemText(request))?.(request) ?? {};
  const lookup =
    request.messages.length === 1 &&
    request.tools?.some((tool) => "name" in tool && tool.name === "read_shop_facts");
  return {
    id: "msg_e2e_fixture",
    type: "message",
    role: "assistant",
    model: request.model,
    content: lookup
      ? [
          {
            type: "tool_use",
            caller: { type: "direct" },
            id: "fixture_lookup",
            name: "read_shop_facts",
            input: {},
          },
        ]
      : [{ type: "text", text: JSON.stringify(answer), citations: null }],
    stop_reason: lookup ? "tool_use" : "end_turn",
    stop_sequence: null,
    stop_details: null,
    container: null,
    diagnostics: null,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation: null,
      inference_geo: null,
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: null,
      speed: null,
    },
  };
}

declare global {
  var __divedayE2EClaudeFixtureShops: Set<string> | undefined;
}

/** One set per server process, whichever bundle layer asks. */
function armedShops(): Set<string> {
  globalThis.__divedayE2EClaudeFixtureShops ??= new Set<string>();
  return globalThis.__divedayE2EClaudeFixtureShops;
}

/** True only inside the browser fleet's own server. */
function e2eFixturesAllowed(env: Environment = liveEnvironment()): boolean {
  return runtimeMode(env).e2eHarness;
}

export function armClaudeFixtures(shopId: string, armed: boolean): void {
  if (armed) armedShops().add(shopId);
  else armedShops().delete(shopId);
}

/**
 * Whether this server armed this shop through the `claudeAssists` fact (`/api/test/shop`).
 * Only a demo shop is ever armed, so `requireDemoTenant` still treats it as
 * one while its flag is cleared.
 */
export function claudeFixturesArmed(shopId: string): boolean {
  return armedShops().has(shopId);
}

/** The fixture provider for an armed shop in the fleet, otherwise null. */
export function e2eClaudeFixtureProvider(
  shopId: string,
  env: Environment = liveEnvironment(),
): ClaudeProvider | null {
  if (!e2eFixturesAllowed(env) || !armedShops().has(shopId)) return null;
  return { createMessage: async (request) => fixtureMessage(request) };
}
