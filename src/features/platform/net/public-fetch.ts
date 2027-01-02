import * as http from "node:http";
import * as https from "node:https";
import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import {
  isUnsafeAddress,
  PrivateAddressError,
  publicOnlyLookup,
  type ResolveHost,
  resolveHost,
} from "./public-address";

/**
 * A `fetch`-shaped request that can reach only public addresses, checked at connect time through Node's `lookup` (global `fetch` would need an `undici` dispatcher, a new dependency). TLS still verifies against the hostname.
 * Deliberately narrow: `http:`/`https:` only; `string`/`Uint8Array` bodies with Content-Length (S3 refuses chunked PUT); never follows a redirect; a fresh connection per request (`agent: false`, so no egress proxy); an idle timeout on the socket.
 */
export type PublicFetchOptions = {
  resolve?: ResolveHost;
};

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function requestBody(body: RequestInit["body"]): Uint8Array | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  throw new TypeError("publicOnlyFetch sends only a string or Uint8Array body");
}

function responseHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  }
  return headers;
}

function responseStream(response: http.IncomingMessage): ReadableStream<Uint8Array> {
  const reader = Readable.toWeb(response).getReader();
  return new ReadableStream({
    async pull(controller) {
      const read: { done: boolean; value?: unknown } = await reader.read();
      if (read.done) controller.close();
      else if (read.value instanceof Uint8Array) controller.enqueue(read.value);
      else controller.error(new TypeError("publicOnlyFetch read a chunk that is not bytes"));
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

function requestUrl(input: URL | RequestInfo): URL {
  if (typeof input !== "string" && !(input instanceof URL)) {
    throw new TypeError("publicOnlyFetch takes a string or URL, not a Request");
  }
  const url = new URL(input);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError(`publicOnlyFetch refuses ${url.protocol}`);
  }
  return url;
}

function bareHostname(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, "$1");
}

/** Plus the literal-IP check Node's skipped `lookup` would miss. */
export function publicOnlyFetch(options: PublicFetchOptions = {}): typeof fetch {
  const send = fetchOverNode(publicOnlyLookup(options.resolve ?? resolveHost));
  const guarded = async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    const hostname = bareHostname(requestUrl(input));
    if (isIP(hostname) && isUnsafeAddress(hostname)) throw new PrivateAddressError();
    return send(input, init);
  };
  return guarded;
}

/** Exported for its own tests; any other caller wants `publicOnlyFetch`. */
const IDLE_TIMEOUT_MS = 30_000;

export function fetchOverNode(
  lookup: LookupFunction,
  options: { idleTimeoutMs?: number } = {},
): typeof fetch {
  const idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const send = async (input: URL | RequestInfo, init: RequestInit = {}): Promise<Response> => {
    const url = requestUrl(input);
    const hostname = bareHostname(url);

    const body = requestBody(init.body);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    if (body) headers["content-length"] = String(body.byteLength);

    const client = url.protocol === "https:" ? https : http;
    return new Promise<Response>((resolve, reject) => {
      const request = client.request(
        {
          protocol: url.protocol,
          hostname,
          port: url.port || undefined,
          path: `${url.pathname}${url.search}`,
          method: init.method ?? "GET",
          headers,
          lookup,
          agent: false,
          signal: init.signal ?? undefined,
          timeout: idleTimeoutMs,
        },
        (response) => {
          const status = response.statusCode ?? 0;
          try {
            const responseBody = NULL_BODY_STATUSES.has(status) ? null : responseStream(response);
            if (responseBody === null) response.resume();
            resolve(
              new Response(responseBody, {
                status,
                statusText: response.statusMessage,
                headers: responseHeaders(response.headers),
              }),
            );
          } catch (error) {
            response.destroy();
            reject(error);
          }
        },
      );
      request.on("timeout", () => {
        request.destroy(new Error("The connection went idle"));
      });
      request.on("error", reject);
      request.end(body);
    });
  };

  return send;
}
