import { expect, it } from "vitest";
import { deployEnvironment, deployedCommit } from "./deployment";

it("reads the host-neutral names first, then Vercel's own", () => {
  const vercel = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_SHA: "b".repeat(40) };
  expect([deployEnvironment(vercel), deployedCommit(vercel)]).toEqual(["preview", "b".repeat(40)]);
  const named = { ...vercel, DEPLOY_ENV: "production", DEPLOY_COMMIT: "a".repeat(40) };
  expect([deployEnvironment(named), deployedCommit(named)]).toEqual(["production", "a".repeat(40)]);
});

it("is undefined on a workstation, and for a name set to nothing", () => {
  expect(deployEnvironment({})).toBeUndefined();
  expect(deployedCommit({ DEPLOY_COMMIT: "", VERCEL_GIT_COMMIT_SHA: "" })).toBeUndefined();
});
