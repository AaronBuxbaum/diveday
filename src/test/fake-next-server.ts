import type * as Server from "next/server";
import { beforeEach, vi } from "vitest";

type Task = Parameters<typeof Server.after>[0];

export const afterCallbacks: Task[] = [];

export const after = vi.fn<typeof Server.after>((task) => {
  afterCallbacks.push(task);
});
export const connection = vi.fn<typeof Server.connection>(async () => undefined);

export async function runAfterCallbacks(): Promise<void> {
  for (let task = afterCallbacks.shift(); task !== undefined; task = afterCallbacks.shift()) {
    await (typeof task === "function" ? task() : task);
  }
}

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof Server>()),
  after,
  connection,
}));

beforeEach(() => {
  afterCallbacks.length = 0;
  after.mockReset().mockImplementation((task) => {
    afterCallbacks.push(task);
  });
  connection.mockReset().mockImplementation(async () => undefined);
});
