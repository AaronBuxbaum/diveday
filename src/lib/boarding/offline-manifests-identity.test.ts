// @vitest-environment jsdom
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { fetchOfflineManifestIdentity, isOfflineManifestReturn } from "./offline-manifest-identity";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("isOfflineManifestReturn", () => {
  it("is true only for the saved boats list", () => {
    expect(isOfflineManifestReturn("/offline-manifest")).toBe(true);
    expect(isOfflineManifestReturn("/offline-manifest/x")).toBe(false);
    expect(isOfflineManifestReturn("/shop")).toBe(false);
    expect(isOfflineManifestReturn(null)).toBe(false);
    expect(isOfflineManifestReturn(undefined)).toBe(false);
  });
});

describe("fetchOfflineManifestIdentity", () => {
  it("returns the worker's words on a 401", async () => {
    server.use(
      http.get("/api/offline-manifests/identity", () =>
        HttpResponse.json(
          { signIn: { title: "Sign in", body: "Your boats are saved." } },
          { status: 401 },
        ),
      ),
    );
    await expect(fetchOfflineManifestIdentity()).resolves.toEqual({
      signedOut: true,
      words: { title: "Sign in", body: "Your boats are saved." },
    });
  });

  it("says signed out with no words when the 401 body is not the right shape", async () => {
    for (const body of [
      { signIn: { title: "Only a title" } },
      { signIn: { body: "Only a body" } },
      {},
    ]) {
      server.use(
        http.get("/api/offline-manifests/identity", () => HttpResponse.json(body, { status: 401 })),
      );
      await expect(fetchOfflineManifestIdentity()).resolves.toEqual({
        signedOut: true,
        words: null,
      });
    }
    server.use(
      http.get("/api/offline-manifests/identity", () => new HttpResponse("nope", { status: 401 })),
    );
    await expect(fetchOfflineManifestIdentity()).resolves.toEqual({
      signedOut: true,
      words: null,
    });
  });

  it("is null on other failures and a shop on success", async () => {
    server.use(
      http.get("/api/offline-manifests/identity", () => new HttpResponse(null, { status: 402 })),
    );
    await expect(fetchOfflineManifestIdentity()).resolves.toBeNull();
    server.use(
      http.get("/api/offline-manifests/identity", () =>
        HttpResponse.json({ shop: { slug: "blue-mantis" } }),
      ),
    );
    await expect(fetchOfflineManifestIdentity()).resolves.toEqual({
      shopSlug: "blue-mantis",
    });
    server.use(http.get("/api/offline-manifests/identity", () => HttpResponse.json({ shop: {} })));
    await expect(fetchOfflineManifestIdentity()).resolves.toBeNull();
  });
});
