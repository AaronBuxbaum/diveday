import { type BrowserContext, expect, type Page } from "@playwright/test";

export async function refuseToKeepStorage(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    if (typeof StorageManager === "undefined") return;
    StorageManager.prototype.persist = () => Promise.resolve(false);
  });
}

export async function offlineStorageAnswered(page: Page): Promise<void> {
  await expect.poll(() => offlineStorageAnswer(page)).toMatch(/^(?:granted|refused|unsupported)$/);
}

function offlineStorageAnswer(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        if (typeof navigator.storage?.persist !== "function") return resolve("unsupported");
        const request = indexedDB.open("diveday-offline-manifests");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const answer = db
            .transaction("keys", "readonly")
            .objectStore("keys")
            .get("storage-persistence-v1");
          answer.onerror = () => reject(answer.error);
          answer.onsuccess = () => {
            db.close();
            resolve(String(answer.result));
          };
        };
      }),
  );
}
