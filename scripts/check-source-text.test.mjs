import { describe, expect, it } from "vitest";

import { credentialIn } from "./check-source-text.mjs";
import { runGuard } from "./guard-fixture.mjs";

// Every root the guard walks has to exist, so a fixture carries all three.
const tree = (files) => ({ "src/": "", "scripts/": "", "e2e/": "", ...files });

describe("check-source-text", () => {
  it("passes UTF-8 source, multi-byte characters included", () => {
    const result = runGuard(
      "check-source-text.mjs",
      tree({ "src/a.ts": 'export const dash = "—";\n', "e2e/b.spec.ts": "// ok\n" }),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("no credential or review test is committed");
  });

  it("refuses a NUL byte", () => {
    const result = runGuard(
      "check-source-text.mjs",
      tree({ "scripts/a.mjs": Buffer.from("const a = 1;\0\n") }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("scripts/a.mjs: contains a NUL byte");
  });

  it("refuses bytes that are not UTF-8 — a Latin-1 save of an accented string", () => {
    const result = runGuard(
      "check-source-text.mjs",
      tree({ "src/b.tsx": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]) }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/b.tsx: is not valid UTF-8");
  });

  it("leaves files that are not source alone", () => {
    const result = runGuard(
      "check-source-text.mjs",
      tree({ "src/photo.png": Buffer.from([0x89, 0x50, 0x00, 0xff]) }),
    );
    expect(result.status).toBe(0);
  });
});

const liveStripeKey = `sk_${"live"}_${"a1B2".repeat(7)}`;

describe("a credential in the repository", () => {
  it("names each kind of live credential it recognises", () => {
    expect(credentialIn(`STRIPE_SECRET_KEY=${liveStripeKey}`)).toBe("a Stripe live key");
    expect(credentialIn(`id: AKIA${"Q".repeat(16)}`)).toBe("an AWS access key id");
    expect(credentialIn(`-----BEGIN RSA ${"PRIVATE"} KEY-----`)).toBe("a private key");
    expect(credentialIn(`token ghp_${"x".repeat(36)}`)).toBe("a GitHub token");
    expect(credentialIn(`sk-ant-${"api03-".repeat(4)}`)).toBe("an Anthropic API key");
  });

  it("leaves the short placeholders tests use and AWS's documented example key alone", () => {
    expect(credentialIn('vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_platform123")')).toBeNull();
    expect(credentialIn('accessKeyId: "AKIAIOSFODNN7EXAMPLE"')).toBeNull();
    expect(credentialIn("rk_live_abcdefgh")).toBeNull();
  });

  it("refuses a document holding one, outside the source roots too", () => {
    const result = runGuard(
      "check-source-text.mjs",
      tree({ "docs/runbook.md": `Paste ${liveStripeKey} into Vercel.\n` }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("docs/runbook.md: holds what looks like a Stripe live key");
  });
});

describe("a reviewer's finding test left behind", () => {
  it("refuses a *.review.test.ts and names the rename", () => {
    const result = runGuard(
      "check-source-text.mjs",
      tree({ "src/lib/boarding/readiness.review.test.ts": "export {};\n" }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "readiness.review.test.ts: a reviewer's finding test; rename it",
    );
  });

  it("leaves an ordinary test whose name only contains review alone", () => {
    const result = runGuard(
      "check-source-text.mjs",
      tree({ "src/features/reviews/review-queue.test.ts": "export {};\n" }),
    );
    expect(result.status).toBe(0);
  });
});
