import { diverTranslator } from "@/i18n/messages";
import { escapeHtml } from "@/lib/platform/html";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { emailButton, type NotificationEmail } from "./email";
import { notificationGreeting } from "./greeting";
import type { Notification } from "./kinds";

type GroupListMail = Extract<Notification, { kind: "group_list" }>;

/**
 * The words of a group list's four emails. Plain DiveDay, no shop: the list
 * is the leader's. Every value a person typed is escaped for the HTML half.
 */
export function groupListEmail(mail: GroupListMail): NotificationEmail {
  const t = diverTranslator(mail.locale);
  const tripDate = formatCalendarDate(mail.tripDate, mail.locale);
  const words = (escapeText: (value: string) => string) => ({
    groupName: escapeText(mail.groupName),
    leaderName: escapeText(mail.leaderName),
    tripDate: escapeText(tripDate),
  });
  const plain = words((value) => value);
  const html = words(escapeHtml);
  switch (mail.event) {
    case "leader_link": {
      const greeting = notificationGreeting(t, mail.leaderName);
      const choose = t("notifications.groupList.leader.choose");
      const keep = t("notifications.groupList.leader.keep");
      const share = t("notifications.groupList.leader.share");
      return {
        subject: t("notifications.groupList.leader.subject", plain),
        text: `${greeting.text}\n\n${t("notifications.groupList.leader.body", plain)}\n\n${choose}:\n${mail.url}\n\n${share}\n${mail.joinUrl}\n\n${keep}\n`,
        html: `<p>${greeting.html}</p><p>${t("notifications.groupList.leader.body", html)}</p>${emailButton(mail.url, choose)}<p>${share}<br><a href="${escapeHtml(mail.joinUrl)}">${escapeHtml(mail.joinUrl)}</a></p><p>${keep}</p>`,
      };
    }
    case "diver_link":
    case "nudge": {
      const greeting = notificationGreeting(t, mail.diverName);
      const choose = t("notifications.groupList.diver.choose");
      const subject =
        mail.event === "nudge"
          ? t("notifications.groupList.nudge.subject", plain)
          : t("notifications.groupList.diver.subject", plain);
      const body = (values: typeof plain) =>
        mail.event === "nudge"
          ? t("notifications.groupList.nudge.body", values)
          : t("notifications.groupList.diver.body", values);
      return {
        subject,
        text: `${greeting.text}\n\n${body(plain)}\n\n${choose}:\n${mail.url}\n`,
        html: `<p>${greeting.html}</p><p>${body(html)}</p>${emailButton(mail.url, choose)}`,
      };
    }
    case "boat_list": {
      const choose = t("notifications.groupList.boat.choose");
      const foot = t("notifications.groupList.boat.foot");
      const values = (escapeText: (value: string) => string) => ({
        ...words(escapeText),
        place: escapeText(mail.place),
        divers: mail.divers,
      });
      return {
        subject: t(
          "notifications.groupList.boat.subject",
          values((value) => value),
        ),
        text: `${t("notifications.groupList.boat.greeting")}\n\n${t(
          "notifications.groupList.boat.body",
          values((value) => value),
        )}\n\n${choose}:\n${mail.url}\n\n${foot}\n`,
        html: `<p>${t("notifications.groupList.boat.greeting")}</p><p>${t("notifications.groupList.boat.body", values(escapeHtml))}</p>${emailButton(mail.url, choose)}<p>${foot}</p>`,
      };
    }
  }
}
