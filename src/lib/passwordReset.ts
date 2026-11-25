import { randomBytes } from "node:crypto";

import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mailer } from "./mailer";
import { findUserByEmail, hashToken, markEmailVerified, setPassword } from "./users";

/** Сколько живёт ссылка восстановления. */
export const RESET_TTL_MIN = 60;
/** Не больше стольких писем на один адрес за час. */
export const RESET_MAX_PER_HOUR = 3;

/**
 * Отправляет ссылку восстановления, если email зарегистрирован.
 * Снаружи результат всегда одинаковый, чтобы нельзя было проверить,
 * есть ли адрес в базе. Предыдущие неиспользованные ссылки перестают работать.
 */
export async function requestPasswordReset(
  db: Db,
  mailer: Mailer,
  config: AppConfig,
  email: string,
  now = new Date(),
): Promise<void> {
  const user = await findUserByEmail(db, email);

  if (!user) {
    return;
  }
  const recent = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM password_reset_tokens WHERE user_id = $1 AND created_at > $2",
    [user.id, new Date(now.getTime() - 60 * 60 * 1000)],
  );

  if (Number(recent[0]?.count ?? 0) >= RESET_MAX_PER_HOUR) {
    return;
  }
  await db.query("UPDATE password_reset_tokens SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL", [
    user.id,
    now,
  ]);

  const token = randomBytes(32).toString("base64url");

  await db.query(
    "INSERT INTO password_reset_tokens (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4)",
    [hashToken(token), user.id, new Date(now.getTime() + RESET_TTL_MIN * 60 * 1000), now],
  );

  const link = `${config.appUrl}/reset-password?token=${token}`;

  await mailer.send({
    to: user.email,
    subject: "Восстановление пароля — Чусофт встреча",
    text:
      `Здравствуйте, ${user.name}!\n\n` +
      `Чтобы задать новый пароль для Чусофт встречи, откройте ссылку:\n${link}\n\n` +
      `Ссылка действует ${RESET_TTL_MIN} минут и сработает один раз.\n` +
      "Если вы не запрашивали восстановление, просто проигнорируйте это письмо — пароль не изменится.",
    html:
      `<p>Здравствуйте, ${escapeHtml(user.name)}!</p>` +
      "<p>Чтобы задать новый пароль для Чусофт встречи, нажмите на кнопку:</p>" +
      `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;color:#fff;` +
      'border-radius:8px;text-decoration:none">Задать новый пароль</a></p>' +
      `<p>Ссылка действует ${RESET_TTL_MIN} минут и сработает один раз.</p>` +
      "<p>Если вы не запрашивали восстановление, просто проигнорируйте это письмо — пароль не изменится.</p>",
  });
}

/** Проверяет ссылку, не используя её (для показа формы). */
export async function isResetTokenValid(db: Db, token: string, now = new Date()): Promise<boolean> {
  const rows = await db.query(
    "SELECT 1 FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2",
    [hashToken(token), now],
  );

  return rows.length > 0;
}

/**
 * Задаёт новый пароль по ссылке. Ссылка гасится атомарно, повторно не сработает.
 * Все сессии пользователя завершаются. Возвращает id пользователя или null.
 */
export async function resetPassword(db: Db, token: string, password: string, now = new Date()): Promise<string | null> {
  const rows = await db.query<{ user_id: string }>(
    `UPDATE password_reset_tokens SET used_at = $2
      WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2
      RETURNING user_id::text AS user_id`,
    [hashToken(token), now],
  );
  const userId = rows[0]?.user_id;

  if (!userId) {
    return null;
  }
  await setPassword(db, userId, password);
  // Переход по ссылке из письма доказывает, что адрес принадлежит пользователю.
  await markEmailVerified(db, userId, now);

  return userId;
}
