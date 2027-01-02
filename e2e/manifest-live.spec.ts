import { DEMO_TODAY_TRIP_ID } from "../src/db/seed/identifiers";
import { offlineCopySaved } from "./deck-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";

signedInAsOwner();

const SUBSCRIBE = JSON.stringify({ type: "subscribe", id: "live" });

test("an open manifest re-reads the moment a change is sent, over the page's own origin", async ({
  page,
}) => {
  await page.route("**/manifest-live", (route) =>
    route.fulfill({
      json: { path: "/event/realtime", protocols: ["aws-appsync-event-ws"], subscribe: SUBSCRIBE },
    }),
  );
  let change = (_revision: number) => {};
  const subscribed = new Promise<string>((resolve) => {
    void page.routeWebSocket("**/event/realtime", (socket) => {
      socket.onMessage((message) => {
        socket.send(JSON.stringify({ type: "subscribe_success", id: "live" }));
        change = (revision) =>
          socket.send(
            JSON.stringify({ type: "data", id: "live", event: [JSON.stringify({ revision })] }),
          );
        resolve(String(message));
      });
    });
  });
  const asked = page.waitForResponse("**/manifest-revision");
  await page.goto(`/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest`);
  expect(await subscribed).toBe(SUBSCRIBE);
  await asked;
  await offlineCopySaved(page);

  const reread = page.waitForRequest(
    (request) => request.url().includes("/manifest?") && request.headers().rsc === "1",
  );
  change(1_000_000);
  await reread;
});
