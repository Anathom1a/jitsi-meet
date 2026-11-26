import { randomBytes } from "node:crypto";

import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mailer } from "./mailer";
import { eraseUserMeetingData } from "./meetingStats";
import { expireUserRecordings } from "./recordings";
import { type User, verifyPassword } from "./users";

export type DeleteAccountResult = "deleted" | "wrong-password";

/**
 * Удаление аккаунта по запросу пользователя (152-ФЗ).
 *
 * Персональные данные стираются: email и имя заменяются заглушкой, пароль — случайным хешем,
 * удаляются сессии, токены, подписка (с сохранённым способом оплаты), постоянная комната, ключи API, привязка Telegram, вебинары, статистика встреч
 * (в чужих встречах имя обезличивается)
 * и попытки входа.
 * Записи о платежах остаются без персональных данных: их нужно хранить для бухгалтерии.
 * После удаления этот email можно зарегистрировать заново.
 */
export async function deleteAccount(
  db: Db,
  mailer: Mailer | undefined,
  config: AppConfig,
  user: User,
  password: string,
  now = new Date(),
): Promise<DeleteAccountResult> {
  if (!(await verifyPassword(db, user.id, password))) {
    return "wrong-password";
  }

  await db.query("DELETE FROM subscriptions WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM personal_rooms WHERE user_id = $1", [user.id]);
  await eraseUserMeetingData(db, user.id);
  // Конспекты стираются сразу, файлы записей удалит ближайшая очистка (POST /api/cron/recordings).
  await expireUserRecordings(db, user.id, now);
  // Своя команда удаляется (участники возвращаются на свои тарифы), членство в чужой снимается.
  await db.query("DELETE FROM teams WHERE owner_user_id = $1", [user.id]);
  await db.query("DELETE FROM team_members WHERE user_id = $1", [user.id]);
  // Свои вебинары удаляются, адрес из списков спикеров чужих вебинаров — тоже.
  await db.query("DELETE FROM webinars WHERE owner_user_id = $1", [user.id]);
  await db.query("DELETE FROM webinar_speakers WHERE email = $1", [user.email]);
  await db.query("DELETE FROM scheduled_meetings WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM calendar_feeds WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM api_keys WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM telegram_links WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM telegram_link_tokens WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM sessions WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM email_change_requests WHERE user_id = $1", [user.id]);
  await db.query("DELETE FROM login_attempts WHERE email = $1", [user.email]);
  await db.query(
    `UPDATE users SET
       email = $2, name = 'Удалённый пользователь', password_hash = $3,
       email_verified_at = NULL, deleted_at = $4
     WHERE id = $1`,
    // Невозможный bcrypt-хеш: войти в удалённый аккаунт нельзя.
    [user.id, `deleted-${user.id}@deleted.invalid`, `!deleted:${randomBytes(16).toString("hex")}`, now],
  );

  if (mailer) {
    try {
      await mailer.send({
        to: user.email,
        subject: "Аккаунт удалён — Чусофт встреча",
        text:
          `Здравствуйте, ${user.name}!\n\n` +
          "Ваш аккаунт Чусофт встречи удалён, персональные данные стёрты, автопродление отключено.\n" +
          "Кассовые чеки, которые уже отправила ЮKassa, остаются у вас в почте.\n\n" +
          `Вернуться можно в любой момент — просто зарегистрируйтесь снова: ${config.appUrl}/register\n\n— Чусофт встреча`,
        html:
          `<p>Здравствуйте, ${escapeHtml(user.name)}!</p>` +
          "<p>Ваш аккаунт Чусофт встречи удалён, персональные данные стёрты, автопродление отключено.</p>" +
          "<p>Кассовые чеки, которые уже отправила ЮKassa, остаются у вас в почте.</p>" +
          `<p>Вернуться можно в любой момент — просто <a href="${escapeHtml(config.appUrl)}/register">зарегистрируйтесь снова</a>.</p>` +
          '<p style="color:#5b6475">— Чусофт встреча</p>',
      });
    } catch (error) {
      console.error("account deletion notice failed", error);
    }
  }

  return "deleted";
}

export async function isUserDeleted(db: Db, userId: string): Promise<boolean> {
  const rows = await db.query<{ deleted: boolean }>("SELECT (deleted_at IS NOT NULL) AS deleted FROM users WHERE id = $1", [
    userId,
  ]);

  return rows[0]?.deleted ?? true;
}
