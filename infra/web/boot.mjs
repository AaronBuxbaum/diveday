import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

/** The app's settings, in place before any of its modules load. What the function's own environment sets wins. */
const { SETTINGS_SECRET: SecretId, SETTINGS_VERSION: VersionId } = process.env;
const { SecretString } = await new SecretsManagerClient().send(
  new GetSecretValueCommand({ SecretId, VersionId }),
);
for (const [key, value] of Object.entries(JSON.parse(SecretString ?? ""))) {
  process.env[key] ??= String(value);
}
await import("./index.mjs");
