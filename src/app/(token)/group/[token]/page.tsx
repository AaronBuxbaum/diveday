import type { Metadata } from "next";
import { connection } from "next/server";
import { EntryDone } from "@/components/account/EntryShell";
import { Copyable } from "@/components/Copyable";
import { DeadLink } from "@/components/DeadLink";
import { Wordmark } from "@/components/Logo";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FormStatus, textareaClassFor } from "@/components/ui/form";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { SECTION_TITLE_CLASS, SUB_TITLE_CLASS } from "@/components/ui/typography";
import { getDb } from "@/db/client";
import { readLeaderPage } from "@/features/groups/group-list";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { formatDateTimeTz } from "@/lib/time/format";
import { GroupTripLine } from "../../_group/GroupTripLine";
import { GAP_KEYS, STATUS_KEYS, STATUS_TONES } from "../../_group/group-words";
import {
  addDiversAction,
  deleteListAction,
  nudgeAction,
  removeDiverAction,
  sendToBoatAction,
} from "./actions";

export const metadata: Metadata = {
  title: "Your group list — DiveDay",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const instant = true;

const DONE_KEYS = {
  added: "groupList.leader.done.added",
  "added-none": "groupList.leader.done.addedNone",
  removed: "groupList.leader.done.removed",
  nudged: "groupList.leader.done.nudged",
  sent: "groupList.leader.done.sent",
} as const;

const REFUSED_KEYS = {
  "boat-email": "groupList.errors.email",
  "rate-limited": "common.rateLimited",
} as const;

type LeaderData = NonNullable<Awaited<ReturnType<typeof readLeaderPage>>>;

function DiverRow({
  token,
  diver,
  t,
}: {
  token: string;
  diver: LeaderData["divers"][number];
  t: DiverTranslator;
}) {
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
      data-testid="group-diver-row"
    >
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{diver.fullName}</p>
        <p className="truncate text-sm text-muted">
          {diver.status === "halfway"
            ? t("groupList.leader.stillMissing", {
                items: diver.gaps.map((gap) => t(GAP_KEYS[gap])).join(", "),
              })
            : diver.email}
        </p>
      </div>
      <Badge tone={STATUS_TONES[diver.status]}>{t(STATUS_KEYS[diver.status])}</Badge>
      <form action={removeDiverAction.bind(null, token)}>
        <input type="hidden" name="diverId" value={diver.id} />
        <InlineConfirm
          triggerLabel={t("groupList.leader.remove")}
          confirmLabel={t("groupList.leader.removeConfirm")}
          pendingLabel={t("words.busy.deleting")}
          triggerClassName={buttonClass({ variant: "ghost", size: "sm" })}
          ariaLabel={t("groupList.leader.removeLabel", { name: diver.fullName })}
          autoResetMs={5000}
        />
      </form>
    </li>
  );
}

function AddDivers({ token, t }: { token: string; t: DiverTranslator }) {
  return (
    <details className="rounded-inset border border-border">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 py-3 font-semibold">
        {t("groupList.leader.addTitle")}
      </summary>
      <form
        action={addDiversAction.bind(null, token)}
        className="flex flex-col gap-3 border-t border-border p-4"
      >
        <Field label={t("groupList.leader.addLabel")} description={t("groupList.leader.addHint")}>
          <textarea name="divers" required rows={4} className={textareaClassFor(4)} />
        </Field>
        <div>
          <SubmitButton
            pendingLabel={t("words.busy.adding")}
            className={buttonClass({ variant: "secondary" })}
          >
            {t("groupList.leader.addSubmit")}
          </SubmitButton>
        </div>
      </form>
    </details>
  );
}

function BoatSection({
  token,
  list,
  locale,
  t,
}: {
  token: string;
  list: LeaderData["list"];
  locale: string;
  t: DiverTranslator;
}) {
  return (
    <section className="flex flex-col gap-3" aria-labelledby="group-boat">
      <h2 id="group-boat" className={SECTION_TITLE_CLASS}>
        {t("groupList.leader.boatTitle")}
      </h2>
      <p className="text-muted">
        {list.sentToBoatAt && list.boatEmail
          ? t("groupList.leader.boatSent", {
              email: list.boatEmail,
              when: formatDateTimeTz(list.sentToBoatAt, locale, list.timeZone),
            })
          : t("groupList.leader.boatBody")}
      </p>
      <form
        action={sendToBoatAction.bind(null, token)}
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
      >
        <Field label={t("groupList.leader.boatEmail")} className="flex-1">
          <input
            name="boatEmail"
            type="email"
            required
            defaultValue={list.boatEmail ?? ""}
            className={controlClass}
          />
        </Field>
        <SubmitButton
          pendingLabel={t("words.busy.sending")}
          className={buttonClass({ variant: "primary" })}
        >
          {t("groupList.leader.boatSubmit")}
        </SubmitButton>
      </form>
    </section>
  );
}

/**
 * **The trip leader's page** (glossary, "Group list"): who is ready, a nudge for the rest, and the
 * list sent to the boat.
 */
export default async function LeaderPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  await connection();
  const [{ token }, { done }] = await Promise.all([params, searchParams]);
  const locale = await requestLocale();
  const t = diverTranslator(locale);
  const data = await readLeaderPage(await getDb(), token);
  if (!data) {
    if (done === "deleted") {
      return (
        <EntryDone
          wordmark
          homeLink
          glyph="done"
          title={t("groupList.leader.deletedTitle")}
          text={t("groupList.leader.deletedText")}
        />
      );
    }
    return <DeadLink t={t} next={t("groupList.deadLinkNext")} />;
  }
  const { list, divers, summary, joinUrl, nudgeable } = data;
  const doneKey = noticeFromParam(done, DONE_KEYS);
  const refusedKey = noticeFromParam(done, REFUSED_KEYS);
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-4 py-8 sm:py-12">
      <FormStatus tone="success" occurrenceKey={done}>
        {doneKey ? t(doneKey) : null}
      </FormStatus>
      <FormStatus occurrenceKey={done}>{refusedKey ? t(refusedKey) : null}</FormStatus>
      <header className="flex flex-col gap-2">
        <Wordmark href="/" className="mb-4" />
        <h1 className="font-brand-display text-3xl font-extrabold text-balance">{list.name}</h1>
        <GroupTripLine list={list} locale={locale} />
        <p className={`mt-2 ${SUB_TITLE_CLASS}`} data-testid="group-ready-count">
          {t("groupList.leader.readyCount", { ready: summary.ready, total: summary.total })}
        </p>
      </header>

      <section className="flex flex-col gap-3" aria-labelledby="group-share">
        <h2 id="group-share" className={SECTION_TITLE_CLASS}>
          {t("groupList.leader.shareTitle")}
        </h2>
        <p className="text-muted">{t("groupList.leader.shareBody")}</p>
        <div>
          <Copyable
            value={joinUrl}
            copyLabel={t("groupList.leader.copyLink")}
            copiedLabel={t("groupList.leader.copied")}
            failedLabel={t("groupList.leader.copyFailed")}
            layout="inline"
          />
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="group-divers">
        <h2 id="group-divers" className={SECTION_TITLE_CLASS}>
          {t("groupList.leader.diversTitle")}
        </h2>
        {divers.length === 0 ? (
          <p className="text-muted">{t("groupList.leader.empty")}</p>
        ) : (
          <ul className="divide-y divide-border rounded-inset border border-border">
            {divers.map((diver) => (
              <DiverRow key={diver.id} token={token} diver={diver} t={t} />
            ))}
          </ul>
        )}
        <AddDivers token={token} t={t} />
        {divers.length > 0 ? (
          <form
            action={nudgeAction.bind(null, token)}
            className="flex flex-wrap items-center gap-3"
          >
            <SubmitButton
              pendingLabel={t("words.busy.sending")}
              disabled={nudgeable === 0}
              className={buttonClass({ variant: "secondary" })}
            >
              {t("groupList.leader.nudge", { count: nudgeable })}
            </SubmitButton>
            <span className="text-sm text-muted">{t("groupList.leader.nudgeHint")}</span>
          </form>
        ) : null}
      </section>

      <BoatSection token={token} list={list} locale={locale} t={t} />

      <footer className="flex flex-col gap-2 border-t border-border pt-6 text-sm text-muted">
        <p>{t("groupList.leader.lifetime")}</p>
        <form action={deleteListAction.bind(null, token)}>
          <InlineConfirm
            triggerLabel={t("groupList.leader.delete")}
            confirmLabel={t("groupList.leader.deleteConfirm")}
            pendingLabel={t("words.busy.deleting")}
            triggerClassName={buttonClass({ variant: "danger-ghost", size: "sm", flush: true })}
            message={t("groupList.leader.deleteMessage")}
            cancelLabel={t("words.dismiss.neverMind")}
          />
        </form>
      </footer>
    </main>
  );
}
