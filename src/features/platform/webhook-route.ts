import { readCappedText } from "@/features/platform/capped-text";
import { logWebhookRefusal, type WebhookName } from "@/features/platform/webhook-refusal";

export type WebhookDelivery = { readonly payload: string; readonly headers: Headers };

export class WebhookRefusal {
  constructor(readonly reason: string) {}
}

export type WebhookRouteSpec<Verified> = {
  readonly webhook: WebhookName;
  readonly maxBytes: number;
  readonly verify: (
    delivery: WebhookDelivery,
  ) => Verified | WebhookRefusal | Promise<Verified | WebhookRefusal>;
  readonly run: (verified: Verified) => Promise<Response>;
};

export type WebhookRoute = (request: Request) => Promise<Response>;

export function webhookRoute<Verified>(spec: WebhookRouteSpec<Verified>): WebhookRoute {
  const refuse = (reason: string) => {
    logWebhookRefusal(spec.webhook, reason);
    return new Response(null, { status: reason === "not_configured" ? 503 : 400 });
  };
  return async (request) => {
    const payload = await readCappedText(request.body, spec.maxBytes);
    if (payload === null) return refuse("unreadable_body");
    const verified = await spec.verify({ payload, headers: request.headers });
    if (verified instanceof WebhookRefusal) return refuse(verified.reason);
    return spec.run(verified);
  };
}
