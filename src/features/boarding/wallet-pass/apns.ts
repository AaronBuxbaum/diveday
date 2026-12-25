import { connect, type IncomingHttpHeaders } from "node:http2";
import { failAfter } from "@/lib/platform/deadline";
import { appleCredentials } from "./config";

const PUSH_DEADLINE_MS = 8_000;

/** Certificate-authenticated PassKit push. The notification deliberately contains no facts. */
export async function pushAppleDevice(pushToken: string): Promise<number> {
  const credentials = appleCredentials();
  if (!credentials) throw new Error("apple_wallet_unconfigured");
  const client = connect("https://api.push.apple.com:443", {
    cert: credentials.signerCert,
    key: credentials.signerKey,
    passphrase: credentials.signerKeyPassphrase,
  });
  try {
    return await failAfter(
      PUSH_DEADLINE_MS,
      () => new Error("wallet_apple_push_timeout"),
      () =>
        new Promise<number>((resolve, reject) => {
          const failed = () => reject(new Error("wallet_apple_push_failed"));
          client.once("error", failed);
          const request = client.request({
            ":method": "POST",
            ":path": `/3/device/${encodeURIComponent(pushToken)}`,
            "apns-topic": credentials.passTypeIdentifier,
            "apns-push-type": "background",
            "apns-priority": "5",
          });
          request.once("response", (headers: IncomingHttpHeaders) => {
            const status = Number(headers[":status"]);
            request.resume();
            request.once("end", () => (status ? resolve(status) : failed()));
          });
          request.once("error", failed);
          request.end("{}");
        }),
    );
  } finally {
    client.destroy();
  }
}
