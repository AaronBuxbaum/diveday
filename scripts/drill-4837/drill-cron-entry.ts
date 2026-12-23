/**
 * The shipped dispatcher behind one log line that ties a call to the schedule firing that made it.
 * A hand-made invoke can forge these fields, so nobody else may invoke the function in a drill.
 */
import { handler as dispatch } from "../../infra/lib/cron-dispatcher-handler";

type DrillEvent = {
  path?: unknown;
  executionId?: unknown;
  scheduledTime?: unknown;
  scheduleArn?: unknown;
};

export async function handler(
  event: DrillEvent,
  context: { awsRequestId?: string },
): Promise<{ status: number }> {
  console.log(
    JSON.stringify({
      event: "drill_schedule_fired",
      requestId: context.awsRequestId,
      executionId: event.executionId,
      scheduledTime: event.scheduledTime,
      scheduleArn: event.scheduleArn,
    }),
  );
  return dispatch({ path: event.path });
}
