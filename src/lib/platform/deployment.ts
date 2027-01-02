import { type Environment, liveEnvironment } from "./env";

/** Which deployment this is: AWS and CI name it `DEPLOY_ENV`, Vercel names it itself. Undefined on a workstation. */
export function deployEnvironment(env: Environment = liveEnvironment()): string | undefined {
  return env.DEPLOY_ENV || env.VERCEL_ENV || undefined;
}

export function deployedCommit(env: Environment = liveEnvironment()): string | undefined {
  return env.DEPLOY_COMMIT || env.VERCEL_GIT_COMMIT_SHA || undefined;
}
