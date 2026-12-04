import { describe, expect, it } from "vitest";
import { createBearerToken } from "@/lib/accounts/bearer-tokens";
import { redactCapabilityUrl } from "@/lib/platform/capability-urls";
import { DAY_MS } from "@/lib/time/clock";
import {
  isSetupLinkTokenShape,
  SETUP_LINK_PARAM,
  SETUP_LINK_TTL_MS,
  setupLinkPath,
} from "./setup-links";

describe("a setup link's token (ADR 20261009-single-use-setup-links)", () => {
  it("has the shape every minted token has, and nothing else does", () => {
    for (let i = 0; i < 20; i += 1) expect(isSetupLinkTokenShape(createBearerToken())).toBe(true);
    const token = createBearerToken();
    for (const candidate of [
      token.slice(1),
      `${token}A`,
      `${token.slice(0, -1)}=`,
      `${token.slice(0, -1)}\n`,
      "",
      undefined,
      null,
      [token],
      new Blob([token]),
    ]) {
      expect(isSetupLinkTokenShape(candidate)).toBe(false);
    }
  });

  // Setup links expire after the settled two-week invitation window.
  it("lasts the two weeks the closed door says it does", () => {
    expect(SETUP_LINK_TTL_MS).toBe(14 * DAY_MS);
  });

  it("never reaches telemetry", () => {
    const token = createBearerToken();
    const redacted = redactCapabilityUrl(`${setupLinkPath(token)}&error=email_taken`);
    expect(redacted).not.toContain(token);
    expect(redacted).toContain("error=email_taken");
    expect(setupLinkPath(token)).toContain(`${SETUP_LINK_PARAM}=`);
  });
});
