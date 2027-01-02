import { defaultProvider } from "@aws-sdk/credential-provider-node";
import type { Environment } from "@/lib/platform/env";
import { sha256S3Payload, signS3RequestHeaders } from "@/lib/platform/s3-signing";
import { nowDate } from "@/lib/time/clock";

const HOST = /^[a-z0-9]+\.appsync-api\.([a-z0-9-]+)\.amazonaws\.com$/;
const PUBLISH_TIMEOUT_MS = 1_500;

export const LIVE_PATH = "/event/realtime";

/** What a browser needs to hear one channel, and nothing that lets it hear another or send. */
export type LiveTicket = {
  readonly path: string;
  readonly protocols: readonly string[];
  readonly subscribe: string;
};

type Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

export type LiveChannel = {
  ticket(channel: string): Promise<LiveTicket>;
  send(channel: string, event: string): Promise<void>;
};

const ownRole = defaultProvider();

/** Null where no live service is set up: screens then rely on their own check. */
export function liveChannel(
  env: Environment,
  { credentials = ownRole, now = nowDate }: LiveChannelOptions = {},
): LiveChannel | null {
  const host = env.LIVE_EVENTS_HOST?.trim();
  if (!host) return null;
  const region = HOST.exec(host)?.[1];
  if (!region) throw new Error("LIVE_EVENTS_HOST is not an AppSync Events HTTP domain");
  const url = new URL(`https://${host}/event`);

  const sign = async (body: string): Promise<Record<string, string>> => {
    const { accessKeyId, secretAccessKey, sessionToken } = await credentials();
    return signS3RequestHeaders({
      method: "POST",
      url,
      headers: {
        accept: "application/json, text/javascript",
        "content-encoding": "amz-1.0",
        "content-type": "application/json; charset=UTF-8",
        ...(sessionToken ? { "x-amz-security-token": sessionToken } : {}),
      },
      payloadSha256Hex: sha256S3Payload(body),
      accessKeyId,
      secretAccessKey,
      region,
      service: "appsync",
      now: now(),
    });
  };

  return {
    async ticket(channel) {
      const [connect, authorization] = await Promise.all([
        sign("{}"),
        sign(JSON.stringify({ channel })),
      ]);
      const header = Buffer.from(JSON.stringify(connect)).toString("base64url");
      return {
        path: LIVE_PATH,
        protocols: ["aws-appsync-event-ws", `header-${header}`],
        subscribe: JSON.stringify({ type: "subscribe", id: "live", channel, authorization }),
      };
    },
    async send(channel, event) {
      const body = JSON.stringify({ channel, events: [event] });
      const response = await fetch(url, {
        method: "POST",
        headers: await sign(body),
        body,
        signal: AbortSignal.timeout(PUBLISH_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`live channel answered ${response.status}`);
    },
  };
}

export type LiveChannelOptions = { credentials?: () => Promise<Credentials>; now?: () => Date };
