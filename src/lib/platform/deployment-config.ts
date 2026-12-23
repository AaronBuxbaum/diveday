import crons from "../../../config/crons.json";

export { DEPLOY_REGIONS, PRIMARY_REGION } from "../../../config/aws-regions.mjs";
export { redScheduledWorkflows, slimRuns } from "../../../config/scheduled-workflows.mjs";

export const SCHEDULED_JOBS: readonly { readonly name: string; readonly schedule: string }[] =
  crons.crons.map(({ path, schedule }) => ({ name: path.slice("/api/cron/".length), schedule }));
