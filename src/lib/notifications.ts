import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mail, type Mailer } from "./mailer";
import { formatRub, getPlan, isPaid, type Plan } from "./plans";
import { DAY_MS } from "./subscription";

/** За сколько дней до автосписания напоминать. */
export const REMINDER_DAYS = 3;

export interface Recipient {
  email: string;
  name: string;
}

export function formatDate(date: Date): string {
  return date.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Moscow" });
}

/** Собирает письмо в одном стиле: текстовая и HTML-версии. */
export function renderMail(
  to: Recipient,
  subject: string,
  paragraphs: string[],
  button?: { label: string; url: string },
): Mail {
  const text =
    `Здравствуйте, ${to.name}!\n\n` +
    paragraphs.join("\n\n") +
    (button ? `\n\n${button.label}: ${button.url}` : "") +
    "\n\n— Чусофт встреча";
  const html =
    `<p>Здравствуйте, ${escapeHtml(to.name)}!</p>` +
    paragraphs.map((p) => `<p style="white-space:pre-line">${escapeHtml(p)}</p>`).join("") +
    (button
      ? `<p><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;` +
        `color:#fff;border-radius:8px;text-decoration:none">${escapeHtml(button.label)}</a></p>`
      : "") +
    '<p style="color:#5b6475">— Чусофт встреча</p>';

  return { to: to.email, subject, text, html };
}

export function paymentSucceededMail(
  config: AppConfig,
  to: Recipient,
  input: { plan: Plan; amountRub: number; periodEnd: Date; kind: "initial" | "renewal"; autoRenew: boolean },
): Mail {
  const { plan } = input;
  const renewal = input.autoRenew
    ? `Следующее списание — ${formatDate(input.periodEnd)}, ${formatRub(plan.priceRub)}. Отключить автопродление можно в кабинете.`
    : `Тариф действует до ${formatDate(input.periodEnd)}. Автопродление выключено.`;

  return renderMail(
    to,
    input.kind === "renewal" ? `Подписка продлена — тариф «${plan.name}»` : `Тариф «${plan.name}» подключён`,
    [
      input.kind === "renewal"
        ? `Мы продлили тариф «${plan.name}» и списали ${formatRub(input.amountRub)} с сохранённой карты.`
        : `Оплата ${formatRub(input.amountRub)} прошла, тариф «${plan.name}» подключён.`,
      renewal,
      "Кассовый чек ЮKassa пришлёт отдельным письмом.",
    ],
    { label: "Открыть кабинет", url: `${config.appUrl}/account` },
  );
}

export function renewalFailedMail(config: AppConfig, to: Recipient, input: { plan: Plan; graceUntil: Date }): Mail {
  return renderMail(
    to,
    `Не удалось продлить тариф «${input.plan.name}»`,
    [
      `Мы не смогли списать ${formatRub(input.plan.priceRub)} за продление тарифа «${input.plan.name}» с сохранённой карты.`,
      `Тариф продолжит работать до ${formatDate(input.graceUntil)}. Мы повторим попытку завтра. ` +
        "Проверьте, что на карте достаточно средств, или оплатите тариф другой картой в кабинете.",
    ],
    { label: "Оплатить в кабинете", url: `${config.appUrl}/account` },
  );
}

export function renewalReminderMail(config: AppConfig, to: Recipient, input: { plan: Plan; chargeDate: Date }): Mail {
  return renderMail(
    to,
    `Скоро продление тарифа «${input.plan.name}»`,
    [
      `${formatDate(input.chargeDate)} мы продлим тариф «${input.plan.name}» и спишем ${formatRub(input.plan.priceRub)} с сохранённой карты.`,
      "Если продлевать не нужно, отключите автопродление в кабинете — тариф будет работать до конца оплаченного периода.",
    ],
    { label: "Управлять подпиской", url: `${config.appUrl}/account` },
  );
}

export function subscriptionEndedMail(config: AppConfig, to: Recipient, input: { plan: Plan }): Mail {
  return renderMail(
    to,
    `Тариф «${input.plan.name}» отключён`,
    [
      `Тариф «${input.plan.name}» закончился, теперь у вас бесплатный тариф: до 10 участников и встречи до 40 минут.`,
      "Вернуть платный тариф можно в кабинете в любой момент.",
    ],
    { label: "Выбрать тариф", url: `${config.appUrl}/account` },
  );
}

/** Отправка без влияния на основную операцию: ошибка письма только логируется. */
export async function sendSafely(mailer: Mailer | undefined, mail: Mail): Promise<boolean> {
  if (!mailer) {
    return false;
  }
  try {
    await mailer.send(mail);

    return true;
  } catch (error) {
    console.error("notification email failed", mail.subject, error);

    return false;
  }
}

/**
 * Напоминания о предстоящем автосписании: за REMINDER_DAYS дней, один раз на период.
 * Запускается из cron вместе с автопродлением.
 */
export async function sendRenewalReminders(db: Db, mailer: Mailer, config: AppConfig, now = new Date()): Promise<number> {
  const due = await db.query<{ user_id: string; plan_id: string; current_period_end: Date; email: string; name: string }>(
    `SELECT s.user_id::text AS user_id, s.plan_id, s.current_period_end, u.email, u.name
       FROM subscriptions s JOIN users u ON u.id = s.user_id
      WHERE s.auto_renew AND s.status = 'active' AND s.payment_method_id IS NOT NULL
        AND s.current_period_end <= $1 AND s.current_period_end > $2
        AND s.reminder_sent_for IS DISTINCT FROM s.current_period_end`,
    [new Date(now.getTime() + REMINDER_DAYS * DAY_MS), new Date(now.getTime() + DAY_MS)],
  );
  let sent = 0;

  for (const sub of due) {
    const plan = getPlan(sub.plan_id);

    if (!isPaid(plan)) {
      continue;
    }
    // Списание идёт за сутки до конца периода.
    const chargeDate = new Date(sub.current_period_end.getTime() - DAY_MS);
    const claimed = await db.query(
      `UPDATE subscriptions SET reminder_sent_for = current_period_end
        WHERE user_id = $1 AND reminder_sent_for IS DISTINCT FROM current_period_end RETURNING 1`,
      [sub.user_id],
    );

    if (claimed.length > 0 && (await sendSafely(mailer, renewalReminderMail(config, sub, { plan, chargeDate })))) {
      sent++;
    }
  }

  return sent;
}

/**
 * Письмо об отключении тарифа: период закончился без продления
 * (автопродление выключено или льготный период истёк). Один раз на период.
 */
export async function notifyEndedSubscriptions(db: Db, mailer: Mailer, config: AppConfig, now = new Date()): Promise<number> {
  const ended = await db.query<{ user_id: string; plan_id: string; email: string; name: string }>(
    `SELECT s.user_id::text AS user_id, s.plan_id, u.email, u.name
       FROM subscriptions s JOIN users u ON u.id = s.user_id
      WHERE s.ended_notified_for IS DISTINCT FROM s.current_period_end
        AND (
          (s.current_period_end <= $1 AND (NOT s.auto_renew OR s.payment_method_id IS NULL))
          OR (s.status = 'past_due' AND s.current_period_end <= $2)
        )`,
    [now, new Date(now.getTime() - config.graceDays * DAY_MS)],
  );
  let sent = 0;

  for (const sub of ended) {
    const claimed = await db.query(
      `UPDATE subscriptions SET ended_notified_for = current_period_end
        WHERE user_id = $1 AND ended_notified_for IS DISTINCT FROM current_period_end RETURNING 1`,
      [sub.user_id],
    );

    if (claimed.length > 0 && (await sendSafely(mailer, subscriptionEndedMail(config, sub, { plan: getPlan(sub.plan_id) })))) {
      sent++;
    }
  }

  return sent;
}
