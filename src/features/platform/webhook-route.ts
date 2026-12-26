import { readCappedText } from "@/features/platform/capped-text";
import { logWebhookRefusal, type WebhookName } from "@/features/platform/webhook-refusal";

export type WebhookDelivery = { readonly payload: string; readonly headers: Headers };

export class WebhookRefusal {
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}

export type WebhookRouteSpec<Verified> = {
  readonly webhook: WebhookName;
  readonly maxBytes: number;
  readonly verify: (
    delivery: WebhookDelivery,
  ) => Verified | WebhookRefusal | Promise<Verified | WebhookRefusal>;
  readonly run: (verified: Verified) => Promise<Response>;
};

const RETRY_LATER: ReadonlySet<string> = new Set(["not_configured", "certificate_unavailable"]);

export type WebhookRoute = (request: Request) => Promise<Response>;

export type WebhookHandshakeSpec = {
  readonly challenge: (params: URLSearchParams) => string | null;
};

export function webhookHandshakeRoute(spec: WebhookHandshakeSpec): WebhookRoute {
  return async (request) => {
    const challenge = spec.challenge(new URL(request.url).searchParams);
    if (!challenge) return new Response(null, { status: 403 });
    return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  };
}

export function webhookRoute<Verified>(spec: WebhookRouteSpec<Verified>): WebhookRoute {
  const refuse = (reason: string) => {
    logWebhookRefusal(spec.webhook, reason);
    return new Response(null, { status: RETRY_LATER.has(reason) ? 503 : 400 });
  };
  return async (request) => {
    const payload = await readCappedText(request.body, spec.maxBytes);
    if (payload === null) return refuse("unreadable_body");
    const verified = await spec.verify({ payload, headers: request.headers });
    if (verified instanceof WebhookRefusal) return refuse(verified.reason);
    return spec.run(verified);
  };
}
