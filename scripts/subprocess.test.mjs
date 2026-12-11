// The wedged-subprocess cases these cover are the ones that hung `pnpm check`
// permanently on a cloud runner (2026-08-14): a child that never exits, with no
// output and no diagnosis. Each case below wedges a real `sleep` and asserts
// the wrapper stops waiting, says which command it stopped waiting on, and
// carries nothing from the child's environment into that message.

import { describe, expect, it, vi } from "vitest";
import { GUARDS } from "./rules-registry.mjs";
import {
  captureBoundedAsync,
  isTimeout,
  readBounded,
  runBounded,
  runBoundedAsync,
  SUBPROCESS_TIMEOUTS,
  TIMEOUT_EXIT_CODE,
} from "./subprocess.mjs";

/**
 * `sleep` is the wedge: a child that will outlive any bound this suite sets and
 * exits only when killed, which is what a hung `git`/`aws`/`cdk` looks like
 * from the parent's side.
 */
const WEDGE = ["sleep", ["30"]];

describe("runBoundedAsync", () => {
  it("requires finite bounds and argv before spawning", () => {
    for (const timeoutMs of [undefined, 0, -1, Infinity, NaN]) {
      expect(() => runBoundedAsync(process.execPath, [], { timeoutMs })).toThrow("timeoutMs");
    }
    expect(() => runBoundedAsync(process.execPath, [], { timeoutMs: 1000, shell: true })).toThrow(
      "shell",
    );
    expect(() => runBoundedAsync(process.execPath, ["bad\0arg"], { timeoutMs: 1000 })).toThrow(
      "NUL",
    );
  });
});

describe("captureBoundedAsync", () => {
  it("kills a wedged child and says it timed out", async () => {
    const result = await captureBoundedAsync(...WEDGE, { timeoutMs: 250 });

    expect(result.timedOut).toBe(true);
    expect(result.status).toBe(TIMEOUT_EXIT_CODE);
  });

  it("hands back an ordinary run's output and exit", async () => {
    const result = await captureBoundedAsync(
      process.execPath,
      ["-e", "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"],
      { timeoutMs: SUBPROCESS_TIMEOUTS.nodeScript },
    );

    expect(result).toMatchObject({ status: 3, timedOut: false, stdout: "out", stderr: "err" });
    expect(result.output).toContain("out");
    expect(result.output).toContain("err");
  });

  it("says a program that cannot start failed, rather than waiting", async () => {
    const result = await captureBoundedAsync("no-such-program-anywhere", [], {
      timeoutMs: SUBPROCESS_TIMEOUTS.nodeScript,
    });

    expect(result.status).toBe(1);
    expect(result.error?.code).toBe("ENOENT");
  });

  it("requires a bound before spawning", () => {
    expect(() => captureBoundedAsync(process.execPath, [], {})).toThrow("timeoutMs");
  });
});

describe("runBounded", () => {
  it("kills a wedged child and reports which command it was", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = runBounded(...WEDGE, { timeoutMs: 250, stdio: "ignore" });

    expect(isTimeout(result)).toBe(true);
    expect(result.status).toBe(TIMEOUT_EXIT_CODE);
    expect(result.error.message).toContain("sleep 30");
    expect(result.error.message).toContain("0.25s");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("sleep 30"));
    error.mockRestore();
  });

  it("leaves an ordinary run untouched", () => {
    const result = runBounded("node", ["-e", "process.stdout.write('ok')"], {
      encoding: "utf8",
      timeoutMs: SUBPROCESS_TIMEOUTS.nodeScript,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("ok");
    expect(isTimeout(result)).toBe(false);
  });

  it("leaves an ordinary non-zero exit distinguishable from a timeout", () => {
    const result = runBounded("node", ["-e", "process.exit(3)"], {
      timeoutMs: SUBPROCESS_TIMEOUTS.nodeScript,
      stdio: "ignore",
    });

    expect(result.status).toBe(3);
    expect(isTimeout(result)).toBe(false);
  });

  it("refuses a call with no bound at all -- the failure this whole module exists to prevent", () => {
    expect(() => runBounded("node", ["-e", ""])).toThrow(/SUBPROCESS_TIMEOUTS/);
  });
});

describe("readBounded", () => {
  it("throws a timeout naming the command rather than Node's bare ETIMEDOUT", () => {
    let thrown;
    try {
      readBounded(...WEDGE, { timeoutMs: 250, stdio: "ignore" });
    } catch (error) {
      thrown = error;
    }

    expect(isTimeout(thrown)).toBe(true);
    // Node's own text is `spawnSync sleep ETIMEDOUT` -- it names neither the
    // subcommand that wedged nor the bound it blew.
    expect(thrown.message).toContain("sleep 30");
    expect(thrown.message).toContain("did not finish within");
  });

  it("rethrows an ordinary failure untouched, so a caller reading stderr still sees it", () => {
    let thrown;
    try {
      readBounded("node", ["-e", "process.stderr.write('ParameterNotFound'); process.exit(1)"], {
        timeoutMs: SUBPROCESS_TIMEOUTS.nodeScript,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      thrown = error;
    }

    // import-vercel-env.mjs's readCheckpoint() tests exactly this string to tell
    // "nothing synced yet" from a real permissions failure.
    expect(thrown.stderr.toString()).toContain("ParameterNotFound");
    expect(isTimeout(thrown)).toBe(false);
  });

  it("returns stdout unchanged", () => {
    expect(
      readBounded("node", ["-e", "process.stdout.write('ok')"], {
        encoding: "utf8",
        timeoutMs: SUBPROCESS_TIMEOUTS.nodeScript,
      }),
    ).toBe("ok");
  });

  it("refuses a call with no bound", () => {
    expect(() => readBounded("node", ["-e", ""])).toThrow(/SUBPROCESS_TIMEOUTS/);
  });
});

describe("the timeout message", () => {
  it("carries nothing from the child's environment or its stdin", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = runBounded(...WEDGE, {
      timeoutMs: 250,
      stdio: "ignore",
      env: { AWS_SECRET_ACCESS_KEY: "sk-not-in-any-message", PATH: process.env.PATH },
    });

    // Half these call sites run with live AWS credentials in `env` and one
    // writes a secret to the child's stdin. The call sites carry CodeQL
    // clear-text-logging comments saying so; this is the wrapper's half of it.
    const printed = error.mock.calls.flat().join("\n");
    expect(printed).not.toContain("sk-not-in-any-message");
    expect(result.error.message).not.toContain("sk-not-in-any-message");
    error.mockRestore();
  });
});

describe("the network stays out of check:repo", () => {
  /**
   * `check-follow-ups.mjs` reads the live tracker through `gh`. Inside `check:repo` it made
   * the tracker a property of every branch: one malformed issue (#2036) turned every open pull
   * request red. It runs on a schedule instead (.github/workflows/follow-ups.yml). The list it
   * spawns is `GUARDS` in `scripts/rules-registry.mjs`.
   */
  it("does not spawn check-follow-ups.mjs", () => {
    expect(GUARDS.map(([, script]) => script)).not.toContain("check-follow-ups.mjs");
  });
});
