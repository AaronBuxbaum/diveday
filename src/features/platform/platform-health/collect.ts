import { z } from "zod";
import {
  DEPLOY_REGIONS,
  PRIMARY_REGION,
  redScheduledWorkflows,
  slimRuns,
} from "@/lib/platform/deployment-config";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { sha256S3Payload, signS3RequestHeaders } from "@/lib/platform/s3-signing";
import { externalHttpBlocked, type Fetch } from "@/lib/platform/seam";
import {
  DAY,
  freshness,
  NOT_CONNECTED,
  noneOpen,
  type PlatformSignalId,
  type SignalReading,
  UNREADABLE,
} from "./rules";

const REPOSITORY = "https://api.github.com/repos/AaronBuxbaum/diveday";
const SENTRY_ISSUES = "https://sentry.io/api/0/projects/diveday/diveday/issues/";
const DRIFT_ISSUE_TITLE = "Infra on main is not deployed";
const READ_TIMEOUT_MS = 15_000;
const WEEKLY = 8 * DAY;
const MONTHLY = 33 * DAY;
const DUMP_ALLOWANCE = 10 * DAY;

type Reader = { env: Environment; fetcher: Fetch; now: Date };

const runSchema = z.object({
  name: z.string().nullable(),
  path: z.string(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  html_url: z.string(),
});
const runsSchema = z.object({ total_count: z.number(), workflow_runs: z.array(runSchema) });
const workflowsSchema = z.object({
  workflows: z.array(z.object({ id: z.number(), path: z.string(), state: z.string() })),
});

async function read(reader: Reader, url: string, headers: Record<string, string>) {
  const response = await reader.fetcher(url, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return response;
}

/** DiveDay's repository is public, so run history needs no token; a token only lifts the rate limit. */
async function github(reader: Reader, path: string): Promise<unknown> {
  const token = reader.env.HEALTH_GITHUB_TOKEN?.trim();
  const response = await read(reader, `${REPOSITORY}${path}`, {
    accept: "application/vnd.github+json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  });
  return response.json();
}

async function latestSuccess(reader: Reader, workflow: string): Promise<Date | null> {
  const { workflow_runs } = runsSchema.parse(
    await github(
      reader,
      `/actions/workflows/${workflow}/runs?branch=main&status=success&per_page=1`,
    ),
  );
  return workflow_runs[0] ? new Date(workflow_runs[0].created_at) : null;
}

async function restoreDrill(reader: Reader): Promise<SignalReading> {
  return freshness(await latestSuccess(reader, "restore-drill.yml"), MONTHLY, reader.now);
}

async function pendingApprovals(reader: Reader): Promise<SignalReading> {
  const { total_count, workflow_runs } = runsSchema.parse(
    await github(reader, "/actions/runs?status=waiting&per_page=100"),
  );
  const oldest = workflow_runs.map((run) => run.created_at).sort()[0];
  return noneOpen(total_count, oldest ? new Date(oldest) : reader.now);
}

/** Read per workflow: one page of the repository's runs is three days of the hourly ones. */
async function scheduledWorkflows(reader: Reader): Promise<SignalReading> {
  const { workflows } = workflowsSchema.parse(
    await github(reader, "/actions/workflows?per_page=100"),
  );
  const pages = await Promise.all(
    workflows
      .filter((workflow) => workflow.state === "active" && workflow.path.startsWith(".github/"))
      .map(async (workflow) =>
        runsSchema.parse(
          await github(
            reader,
            `/actions/workflows/${workflow.id}/runs?event=schedule&branch=main&per_page=5`,
          ),
        ),
      ),
  );
  const runs: unknown = slimRuns(pages.flatMap((page) => page.workflow_runs));
  const red = redScheduledWorkflows(runs, reader.now.getTime()) ?? [];
  const since = red.map((workflow) => workflow.since).sort()[0];
  return noneOpen(red.length, since ? new Date(since) : reader.now);
}

/** Green needs a recent comparison as well as no open issue: a check that stopped running finds nothing. */
async function infraDrift(reader: Reader): Promise<SignalReading> {
  const [compared, open] = await Promise.all([
    latestSuccess(reader, "infra.yml"),
    github(reader, "/issues?state=open&creator=app/github-actions&per_page=100"),
  ]);
  const drift = z
    .array(z.object({ title: z.string(), created_at: z.string() }))
    .parse(open)
    .filter((issue) => issue.title === DRIFT_ISSUE_TITLE);
  if (drift[0]) return noneOpen(drift.length, new Date(drift[0].created_at));
  return freshness(compared, WEEKLY, reader.now);
}

async function criticalAdvisories(reader: Reader): Promise<SignalReading> {
  if (!reader.env.HEALTH_GITHUB_TOKEN?.trim()) return NOT_CONNECTED;
  const alerts = z
    .array(z.object({ created_at: z.string() }))
    .parse(await github(reader, "/dependabot/alerts?state=open&severity=critical&per_page=100"));
  const oldest = alerts.map((alert) => alert.created_at).sort()[0];
  return noneOpen(alerts.length, oldest ? new Date(oldest) : reader.now);
}

async function sentryIssues(reader: Reader): Promise<SignalReading> {
  const token = reader.env.HEALTH_SENTRY_TOKEN?.trim();
  if (!token) return NOT_CONNECTED;
  const query = "?query=is%3Aunresolved&statsPeriod=14d&limit=100";
  const response = await read(reader, `${SENTRY_ISSUES}${query}`, {
    authorization: `Bearer ${token}`,
    accept: "application/json",
  });
  const listed = z.array(z.unknown()).parse(await response.json()).length;
  const hits = Number(response.headers.get("x-hits") ?? Number.NaN);
  return noneOpen(Number.isInteger(hits) ? Math.max(hits, listed) : listed, reader.now);
}

function awsConfig(env: Environment) {
  const accessKeyId = env.HEALTH_AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.HEALTH_AWS_SECRET_ACCESS_KEY?.trim();
  return accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : null;
}

/** One CloudWatch read, or null when no credential is set. Throws unless AWS answered the action asked. */
async function cloudwatch(
  reader: Reader,
  region: string,
  action: "DescribeAlarms" | "GetMetricStatistics",
  parameters: Record<string, string>,
): Promise<string | null> {
  const config = awsConfig(reader.env);
  if (!config) return null;
  const url = new URL(`https://monitoring.${region}.amazonaws.com/`);
  url.search = new URLSearchParams({
    Action: action,
    Version: "2010-08-01",
    ...parameters,
  }).toString();
  const { host: _host, ...headers } = signS3RequestHeaders({
    ...config,
    region,
    method: "GET",
    url,
    service: "monitoring",
    payloadSha256Hex: sha256S3Payload(""),
    now: reader.now,
  });
  const answer = await (await read(reader, url.toString(), headers)).text();
  if (!answer.includes(`<${action}Result`)) throw new Error("unexpected_answer");
  return answer;
}

/** The freshness check logs the newest sound dump's day; it runs weekly, so its news can be a week old. */
async function lastDump(reader: Reader): Promise<SignalReading> {
  const answer = await cloudwatch(reader, PRIMARY_REGION, "GetMetricStatistics", {
    Namespace: "DiveDay/Backups",
    MetricName: "NewestDumpDay",
    StartTime: new Date(reader.now.getTime() - 60 * DAY).toISOString(),
    EndTime: reader.now.toISOString(),
    Period: "86400",
    "Statistics.member.1": "Maximum",
  });
  if (answer === null) return NOT_CONNECTED;
  const days = [...answer.matchAll(/<Maximum>([\d.E+]+)<\/Maximum>/g)]
    .map((match) => Number(match[1]) * DAY)
    .filter((time) => time <= reader.now.getTime());
  const newest = days.length > 0 ? new Date(Math.max(...days)) : null;
  return freshness(newest, DUMP_ALLOWANCE, reader.now);
}

async function cloudwatchAlarms(reader: Reader): Promise<SignalReading> {
  let ringing = 0;
  for (const region of DEPLOY_REGIONS) {
    const answer = await cloudwatch(reader, region, "DescribeAlarms", {
      MaxRecords: "100",
      StateValue: "ALARM",
    });
    if (answer === null) return NOT_CONNECTED;
    ringing += [...answer.matchAll(/<AlarmArn>/g)].length;
  }
  return noneOpen(ringing, reader.now);
}

const READERS: Record<PlatformSignalId, (reader: Reader) => Promise<SignalReading>> = {
  last_dump: lastDump,
  restore_drill: restoreDrill,
  cloudwatch_alarms: cloudwatchAlarms,
  sentry_issues: sentryIssues,
  pending_approvals: pendingApprovals,
  critical_advisories: criticalAdvisories,
  scheduled_workflows: scheduledWorkflows,
  infra_drift: infraDrift,
};

/** Every outside signal, read once. One that fails is `unreadable`, and never stops the others. */
export async function collectPlatformSignals({
  env = liveEnvironment(),
  fetcher = fetch,
  now,
}: {
  env?: Environment;
  fetcher?: Fetch;
  now: Date;
}): Promise<Record<PlatformSignalId, SignalReading>> {
  const blocked = externalHttpBlocked(env, fetcher);
  const readSignal = async (id: PlatformSignalId) => {
    if (blocked) return NOT_CONNECTED;
    try {
      return await READERS[id]({ env, fetcher, now });
    } catch {
      return UNREADABLE;
    }
  };
  const [dump, drill, alarms, sentry, approvals, advisories, workflows, drift] = await Promise.all([
    readSignal("last_dump"),
    readSignal("restore_drill"),
    readSignal("cloudwatch_alarms"),
    readSignal("sentry_issues"),
    readSignal("pending_approvals"),
    readSignal("critical_advisories"),
    readSignal("scheduled_workflows"),
    readSignal("infra_drift"),
  ]);
  return {
    last_dump: dump,
    restore_drill: drill,
    cloudwatch_alarms: alarms,
    sentry_issues: sentry,
    pending_approvals: approvals,
    critical_advisories: advisories,
    scheduled_workflows: workflows,
    infra_drift: drift,
  };
}
