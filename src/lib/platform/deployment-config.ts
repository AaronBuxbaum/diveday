import crons from "../../../config/crons.json";

export { DEPLOY_REGIONS, PRIMARY_REGION } from "../../../config/aws-regions.mjs";
export { redScheduledWorkflows, slimRuns } from "../../../config/scheduled-workflows.mjs";

export const SCHEDULED_JOBS: readonly { readonly name: string; readonly schedule: string }[] =
  Object.entries(crons.crons).map(([name, schedule]) => ({ name, schedule }));
