import { describe, expect, it } from "vitest";

import { route } from "./verify.mjs";

describe("route", () => {
  it("sends --push and its flags to the push gate, without the --push itself", () => {
    expect(route(["--push", "--quick"])).toEqual({ mode: "push", args: ["--quick"] });
  });

  it("sends everything else, --plan included, to the worktree check", () => {
    expect(route(["--plan"])).toEqual({ mode: "worktree", args: ["--plan"] });
    expect(route([])).toEqual({ mode: "worktree", args: [] });
  });
});
