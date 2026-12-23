import { describe, expect, it } from "vitest";
import { certCheckReadiness } from "./cert-check-readiness";

const AGENCIES = [
  { key: "ssi", name: "SSI" },
  { key: "naui", name: "NAUI" },
  { key: "sdi", name: "SDI" },
  { key: "gue", name: "GUE" },
];
const HELLO = {
  version: "1.10.0",
  agencies: ["ssi", "naui", "sdi", "gue", "padi"],
  elearning: ["padi"],
  blocked: [],
};
const CURRENT = { state: "current", version: "1.10.0" } as const;

/** extension-certs-15, -22: one line from the extension's own answers, no button to press. */
describe("certCheckReadiness", () => {
  it("says absent or outdated from the marker alone, asking nothing", () => {
    const base = { hello: undefined, padi: undefined, padiOn: true, agencies: AGENCIES };
    expect(certCheckReadiness({ ...base, presence: { state: "absent" } })).toEqual({
      state: "absent",
    });
    expect(
      certCheckReadiness({ ...base, presence: { state: "outdated", version: "1.2.0" } }),
    ).toEqual({ state: "outdated", version: "1.2.0" });
  });

  it("is asking until hello answers, and silent when it never does", () => {
    const base = { presence: CURRENT, padi: undefined, padiOn: true, agencies: AGENCIES };
    expect(certCheckReadiness({ ...base, hello: undefined })).toEqual({
      state: "asking",
      version: "1.10.0",
    });
    expect(certCheckReadiness({ ...base, hello: null })).toEqual({
      state: "silent",
      version: "1.10.0",
    });
  });

  it("names the agencies ready, those Chrome keeps it off, and PADI's sign-in", () => {
    expect(
      certCheckReadiness({
        presence: CURRENT,
        hello: { ...HELLO, blocked: ["sdi"] },
        padi: "signed_in",
        padiOn: true,
        agencies: AGENCIES,
      }),
    ).toEqual({
      state: "current",
      version: "1.10.0",
      ready: ["SSI", "NAUI", "GUE"],
      blocked: ["SDI"],
      padi: "signed_in",
    });
  });

  it("leaves out an agency this copy does not check, and says PADI is off when the shop's switch is", () => {
    const readiness = certCheckReadiness({
      presence: CURRENT,
      hello: { ...HELLO, agencies: ["naui"] },
      padi: "signed_in",
      padiOn: false,
      agencies: AGENCIES,
    });
    expect(readiness).toMatchObject({ ready: ["NAUI"], blocked: [], padi: "off" });
  });

  it("says nothing of PADI when the extension did not answer for it", () => {
    expect(
      certCheckReadiness({
        presence: CURRENT,
        hello: HELLO,
        padi: null,
        padiOn: true,
        agencies: AGENCIES,
      }),
    ).toMatchObject({ padi: "unknown" });
  });
});
