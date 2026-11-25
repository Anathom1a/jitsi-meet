import { randomBytes } from "node:crypto";

import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mailer } from "./mailer";
import { hashToken, markEmailVerified, type User } from "./users";

/** Сколько живёт ссылка подтверждения. */
export const VERIFY_TTL_HOURS = 24;
/** Не больше стольких писем подтверждения в час на пользователя. */
export const VERIFY_MAX_PER_HOUR = 3;

export type SendVerificationResult = "sent" | "already-verified" | "rate-limited";

/** Отправляет письмо со ссылкой подтверждения. Предыдущие ссылки перестают работать. */
export async function sendVerificationEmail(
  db: Db,
  mailer: Mailer,
  config: AppConfig,
  user: User,
  now = new Date(),
): Promise<SendVerificationResult> {
  if (user.emailVerified) {
    return "already-verified";
  }
  const recent = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM email_verification_tokens WHERE user_id = $1 AND created_at > $2",
    [user.id, new Date(now.getTime() - 60 * 60 * 1000)],
  );

  if (Number(recent[0]?.count ?? 0) >= VERIFY_MAX_PER_HOUR) {
    return "rate-limited";
  }
  await db.query("UPDATE email_verification_tokens SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL", [
    user.id,
    now,
  ]);

  const token = randomBytes(32).toString("base64url");

  await db.query(
    "INSERT INTO email_verification_tokens (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4)",
    [hashToken(token), user.id, new Date(now.getTime() + VERIFY_TTL_HOURS * 60 * 60 * 1000), now],
  );

  const link = `${config.appUrl}/verify-email?token=${token}`;

  await mailer.send({
    to: user.email,
    subject: "Подтвердите email — Чусофт встреча",
    text:
      `Здравствуйте, ${user.name}!\n\n` +
      `Подтвердите, что это ваш адрес, — откройте ссылку:\n${link}\n\n` +
      `На этот адрес будут приходить чеки об оплате и важные уведомления.\n` +
      `Ссылка действует ${VERIFY_TTL_HOURS} часа.\n` +
      "Если вы не регистрировались в Чусофт встрече, просто проигнорируйте это письмо.",
    html:
      `<p>Здравствуйте, ${escapeHtml(user.name)}!</p>` +
      "<p>Подтвердите, что это ваш адрес:</p>" +
      `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;color:#fff;` +
      'border-radius:8px;text-decoration:none">Подтвердить email</a></p>' +
      "<p>На этот адрес будут приходить чеки об оплате и важные уведомления. " +
      `Ссылка действует ${VERIFY_TTL_HOURS} часа.</p>` +
      "<p>Если вы не регистрировались в Чусофт встрече, просто проигнорируйте это письмо.</p>",
  });

  return "sent";
}

export type VerifyEmailResult = "verified" | "already-verified" | "invalid";

/**
 * Подтверждает email по ссылке. Если ссылку уже открыл почтовый сканер
 * или сам пользователь, повторный переход показывает «уже подтверждён».
 */
export async function verifyEmail(db: Db, token: string, now = new Date()): Promise<VerifyEmailResult> {
  const used = await db.query<{ user_id: string }>(
    `UPDATE email_verification_tokens SET used_at = $2
      WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2
      RETURNING user_id::text AS user_id`,
    [hashToken(token), now],
  );

  if (used[0]) {
    await markEmailVerified(db, used[0].user_id, now);

    return "verified";
  }
  const rows = await db.query<{ verified: boolean }>(
    `SELECT (u.email_verified_at IS NOT NULL) AS verified
       FROM email_verification_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1`,
    [hashToken(token)],
  );

  return rows[0]?.verified ? "already-verified" : "invalid";
}
