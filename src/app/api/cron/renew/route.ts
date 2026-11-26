import { timingSafeEqual } from "node:crypto";

import { renewDueSubscriptions } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { getDb } from "@/lib/db";
import { getGateway } from "@/lib/gateway";
import { pruneApiRequests } from "@/lib/apiKeys";
import { pruneAudit } from "@/lib/audit";
import { sendClientReminders } from "@/lib/booking";
import { pruneKnocks } from "@/lib/lobby";
import { pruneLoginAttempts } from "@/lib/loginThrottle";
import { pruneMeetingStats } from "@/lib/meetingStats";
import { tryGetMailer } from "@/lib/mailer";
import { notifyEndedSubscriptions, sendRenewalReminders } from "@/lib/notifications";
import { sendReminders } from "@/lib/schedule";
import { sendTicketReminders } from "@/lib/tickets";
import { getTelegram } from "@/lib/telegram/client";

function authorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? "");

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Регулярные задачи подписок. Вызывать по cron раз в час:
 *   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://my.chusoft.ru/api/cron/renew
 * 1) напоминания о списании за 3 дня; 2) автопродление; 3) письма об отключении тарифа;
 * 4) очистка журналов; 5) напоминания о запланированных встречах (за 15 минут — запускать раз в 5 минут);
 * 6) напоминания клиентам онлайн-записи (за час) и зарегистрированным на вебинары (за сутки и за час).
 */
export async function POST(request: Request) {
  const config = getConfig();

  if (!config.cronSecret) {
    return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  }
  if (!authorized(request.headers.get("authorization"), config.cronSecret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const db = await getDb();
  const mailer = tryGetMailer();
  const now = new Date();
  const reminders = mailer ? await sendRenewalReminders(db, mailer, config, now) : 0;
  const renewals = await renewDueSubscriptions(db, getGateway(), config, now, mailer);
  const ended = mailer ? await notifyEndedSubscriptions(db, mailer, config, now) : 0;
  const prunedLoginAttempts = await pruneLoginAttempts(db, now);
  const prunedApiRequests = await pruneApiRequests(db, now);
  const prunedMeetings = await pruneMeetingStats(db, now);
  const prunedAudit = await pruneAudit(db, now);
  await pruneKnocks(db, now);
  let telegram;

  try {
    telegram = getTelegram();
  } catch {
    telegram = undefined;
  }
  const meetingReminders = await sendReminders(db, config, { mailer, telegram }, now);
  const bookingReminders = await sendClientReminders(db, config, mailer, now);
  const webinarReminders = await sendTicketReminders(db, config, mailer, now);

  return Response.json({
    ...renewals,
    reminders,
    ended,
    prunedLoginAttempts,
    prunedApiRequests,
    prunedMeetings,
    prunedAudit,
    meetingReminders,
    bookingReminders,
    webinarReminders,
  });
}
