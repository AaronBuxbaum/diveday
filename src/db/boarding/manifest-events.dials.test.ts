import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { unseededTestDb } from "@/test/db";

const dialed: string[] = [];

vi.mock("pg", () => ({
  Client: class extends EventEmitter {
    constructor(options: { connectionString: string }) {
      super();
      dialed.push(options.connectionString);
    }
    async connect() {}
    async query() {}
    async end() {}
  },
}));

const { publishManifestEvent, subscribeManifestEvents } = await import("./manifest-events");

function forgetTheSharedConnection(): void {
  globalThis.divedayManifestListeners = undefined;
  globalThis.divedayManifestListen = undefined;
}

async function recordingDb() {
  const statements: unknown[] = [];
  const real = await unseededTestDb();
  const db = new Proxy(real, {
    get(target, property, receiver) {
      if (property === "execute") {
        return (statement: Parameters<AppDb["execute"]>[0]) => {
          statements.push(statement);
          return target.execute(statement);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db, statements };
}

beforeEach(() => {
  dialed.length = 0;
  forgetTheSharedConnection();
  vi.stubEnv("DATABASE_URL_UNPOOLED", "");
  vi.stubEnv("DATABASE_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  forgetTheSharedConnection();
});

describe("subscribeManifestEvents", () => {
  it("dials the database the moment a viewer subscribes", () => {
    vi.stubEnv("DATABASE_URL", "postgres://pooled.example/app");
    subscribeManifestEvents("shop-a", "trip-1", () => {})();
    expect(dialed).toHaveLength(1);
    expect(dialed[0]).toContain("pooled.example");
  });

  it("dials once for every viewer it serves", () => {
    vi.stubEnv("DATABASE_URL", "postgres://pooled.example/app");
    subscribeManifestEvents("shop-a", "trip-1", () => {});
    subscribeManifestEvents("shop-a", "trip-2", () => {});
    expect(dialed).toHaveLength(1);
  });

  it("prefers the direct connection when one is named", () => {
    vi.stubEnv("DATABASE_URL", "postgres://pooled.example/app");
    vi.stubEnv("DATABASE_URL_UNPOOLED", "postgres://direct.example/app");
    subscribeManifestEvents("shop-a", "trip-1", () => {})();
    expect(dialed).toHaveLength(1);
    expect(dialed[0]).toContain("direct.example");
  });

  it("dials nothing where no database is named", () => {
    subscribeManifestEvents("shop-a", "trip-1", () => {})();
    expect(dialed).toEqual([]);
  });
});

describe("publishManifestEvent", () => {
  it("tells the subscriber in this process and sends nothing where no database is named", async () => {
    const heard: string[] = [];
    const unsubscribe = subscribeManifestEvents("shop-a", "trip-1", () => heard.push("heard"));
    const { db, statements } = await recordingDb();
    await publishManifestEvent(db, "shop-a", "trip-1");
    unsubscribe();
    expect(heard).toEqual(["heard"]);
    expect(statements).toEqual([]);
  });

  it("sends one notification through the database, and leaves delivery to it, where one is named", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://pooled.example/app");
    const heard: string[] = [];
    const unsubscribe = subscribeManifestEvents("shop-a", "trip-1", () => heard.push("heard"));
    const { db, statements } = await recordingDb();
    await publishManifestEvent(db, "shop-a", "trip-1");
    unsubscribe();
    expect(statements).toHaveLength(1);
    expect(heard).toEqual([]);
  });
});
