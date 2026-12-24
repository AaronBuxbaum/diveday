// One bounded S3 request at a time: reading, comparing and writing a published object.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { aborted, BLOB_KEY } from "./reg-suit-bundle-validation.mjs";

function errorCode(error) {
  return error?.Code ?? error?.code ?? error?.name;
}

export function isMissing(error) {
  return (
    error?.$metadata?.httpStatusCode === 404 ||
    ["NotFound", "NoSuchKey", "404"].includes(errorCode(error))
  );
}

export function isPreconditionFailed(error) {
  return (
    error?.$metadata?.httpStatusCode === 412 ||
    ["PreconditionFailed", "412"].includes(errorCode(error))
  );
}

export function isConditionalConflict(error) {
  return (
    error?.$metadata?.httpStatusCode === 409 ||
    ["ConditionalRequestConflict", "409"].includes(errorCode(error))
  );
}

/** A content-addressed image lives at the bucket root, not under a commit prefix. */
function objectKey(actualKey, key) {
  return BLOB_KEY.test(key) ? key : `${actualKey}/${key}`;
}

export async function send(client, command, signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return client.send(command, {
    abortSignal: AbortSignal.any([signal, timeout]),
  });
}

export async function headObject({ client, commands, bucket, actualKey, key, signal, timeoutMs }) {
  return send(
    client,
    new commands.HeadObjectCommand({
      Bucket: bucket,
      Key: objectKey(actualKey, key),
      ChecksumMode: "ENABLED",
    }),
    signal,
    timeoutMs,
  );
}

function expectedMetadata(entry, prNumber) {
  const metadata = {
    "diveday-sha256": entry.sha256,
    "diveday-size": String(entry.size),
  };
  if (prNumber) metadata["diveday-pr-number"] = prNumber;
  if (entry.kind === "blob") metadata["diveday-blob-sha256"] = entry.blobSha256;
  if (entry.kind === "marker") {
    metadata["diveday-snapshot-version"] = entry.snapshotVersion;
    metadata["diveday-publication-id"] = entry.publicationId;
  }
  return metadata;
}

function metadataMatches(head, entry, prNumber) {
  const expected = expectedMetadata(entry, prNumber);
  const actual = head?.Metadata ?? {};
  const ownerMatches = prNumber
    ? actual["diveday-pr-number"] === prNumber
    : actual["diveday-pr-number"] === undefined || actual["diveday-pr-number"] === "None";
  return (
    head?.ContentLength === entry.size &&
    head?.ContentType === entry.contentType &&
    head?.ContentEncoding === "gzip" &&
    ownerMatches &&
    Object.entries(expected).every(([key, value]) => actual[key] === value)
  );
}

async function hashExistingBody({
  client,
  commands,
  bucket,
  actualKey,
  entry,
  head,
  signal,
  timeoutMs,
}) {
  if (!head.ETag) return false;
  const result = await send(
    client,
    new commands.GetObjectCommand({
      Bucket: bucket,
      Key: objectKey(actualKey, entry.key),
      IfMatch: head.ETag,
    }),
    signal,
    timeoutMs,
  );
  const body = result.Body;
  if (!body || typeof body[Symbol.asyncIterator] !== "function") {
    body?.destroy?.();
    return false;
  }
  const requestSignal = AbortSignal.timeout(timeoutMs);
  const signalBoth = AbortSignal.any([signal, requestSignal]);
  const stopBody = () => body.destroy?.(signalBoth.reason ?? new Error("publisher aborted"));
  signalBoth.addEventListener("abort", stopBody, { once: true });
  const hash = createHash("sha256");
  try {
    if (signalBoth.aborted) {
      stopBody();
      throw signalBoth.reason ?? new Error("publisher aborted");
    }
    for await (const chunk of body) {
      aborted(signalBoth);
      hash.update(chunk);
    }
    aborted(signalBoth);
  } catch (error) {
    if (signalBoth.aborted) throw signalBoth.reason ?? error;
    throw error;
  } finally {
    signalBoth.removeEventListener("abort", stopBody);
  }
  return (
    result.ContentLength === entry.size &&
    result.ContentType === entry.contentType &&
    result.ContentEncoding === "gzip" &&
    hash.digest("hex") === entry.sha256
  );
}

export async function existingMatches({
  client,
  commands,
  bucket,
  actualKey,
  entry,
  prNumber,
  signal,
  timeoutMs,
}) {
  const head = await headObject({
    client,
    commands,
    bucket,
    actualKey,
    key: entry.key,
    signal,
    timeoutMs,
  });
  if (!metadataMatches(head, entry, prNumber)) return { matches: false, head };
  const expectedChecksum = Buffer.from(entry.sha256, "hex").toString("base64");
  if (head.ChecksumSHA256 === expectedChecksum) return { matches: true, head };
  return {
    matches: await hashExistingBody({
      client,
      commands,
      bucket,
      actualKey,
      entry,
      head,
      signal,
      timeoutMs,
    }),
    head,
  };
}

export async function putObject({
  client,
  commands,
  bucket,
  actualKey,
  entry,
  prNumber,
  signal,
  timeoutMs,
  condition,
}) {
  const metadata = expectedMetadata(entry, prNumber);
  const checksum = Buffer.from(entry.sha256, "hex").toString("base64");
  const body = createReadStream(entry.file);
  body.on("error", () => {});
  const input = {
    Bucket: bucket,
    Key: objectKey(actualKey, entry.key),
    Body: body,
    ContentLength: entry.size,
    ContentType: entry.contentType,
    ContentEncoding: "gzip",
    Metadata: metadata,
    ChecksumSHA256: checksum,
    ...condition,
  };
  try {
    const result = await send(client, new commands.PutObjectCommand(input), signal, timeoutMs);
    if (result.ChecksumSHA256 !== checksum) {
      throw new Error(`S3 checksum response mismatch at ${actualKey}/${entry.key}`);
    }
    return result;
  } catch (error) {
    body.destroy();
    if (!body.closed) await new Promise((resolve) => body.once("close", resolve));
    throw error;
  }
}

export async function putCreateOnly(args) {
  try {
    return await putObject({ ...args, condition: { IfNoneMatch: "*" } });
  } catch (error) {
    if (!isConditionalConflict(error)) throw error;
    // S3 recommends one retry after a conditional-write 409.
    return putObject({ ...args, condition: { IfNoneMatch: "*" } });
  }
}
