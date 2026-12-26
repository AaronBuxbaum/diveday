import type { SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { sesNotificationProvider } from "@/lib/messages/notifications/ses";

/** The real SES provider over a recording client, so a test sees what the provider itself holds. */
export function recordingSes(): { sent: SendEmailCommand[]; provider: NotificationProvider } {
  const sent: SendEmailCommand[] = [];
  const provider = sesNotificationProvider(
    { region: "us-east-1", from: "crew@ses.dive.day", accessKeyId: "id", secretAccessKey: "key" },
    {
      client: {
        async send(command) {
          sent.push(command);
          return { MessageId: `ses_${sent.length}` };
        },
      },
    },
  );
  return { sent, provider };
}
