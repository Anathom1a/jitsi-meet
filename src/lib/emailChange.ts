import { randomBytes } from "node:crypto";

import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mail, type Mailer } from "./mailer";
import { findUserByEmail, getUserById, hashToken, normalizeEmail, type User } from "./users";

/** Сколько живёт ссылка подтверждения нового адреса. */
export const CHANGE_TTL_HOURS = 24;
/** Не больше стольких запросов на смену в час. */
export const CHANGE_MAX_PER_HOUR = 3;

export type RequestEmailChangeResult = "sent" | "same" | "taken" | "rate-limited";

function simpleMail(to: { email: string; name: string }, subject: string, lines: string[], button?: { label: string; url: string }): Mail {
  return {
    to: to.email,
    subject,
    text: `Здравствуйте, ${to.name}!\n\n${lines.join("\n\n")}${button ? `\n\n${button.label}: ${button.url}` : ""}\n\n— Чусофт встреча`,
    html:
      `<p>Здравствуйте, ${escapeHtml(to.name)}!</p>` +
      lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("") +
      (button
        ? `<p><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;` +
          `color:#fff;border-radius:8px;text-decoration:none">${escapeHtml(button.label)}</a></p>`
        : "") +
      '<p style="color:#5b6475">— Чусофт встреча</p>',
  };
}

/**
 * Запрос смены email. Ссылка подтверждения уходит на новый адрес,
 * на текущий — уведомление о запросе. Пароль проверяется до вызова.
 */
export async function requestEmailChange(
  db: Db,
  mailer: Mailer,
  config: AppConfig,
  user: User,
  newEmailInput: string,
  now = new Date(),
): Promise<RequestEmailChangeResult> {
  const newEmail = normalizeEmail(newEmailInput);

  if (newEmail === user.email) {
    return "same";
  }
  if (await findUserByEmail(db, newEmail)) {
    return "taken";
  }
  const recent = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM email_change_requests WHERE user_id = $1 AND created_at > $2",
    [user.id, new Date(now.getTime() - 60 * 60 * 1000)],
  );

  if (Number(recent[0]?.count ?? 0) >= CHANGE_MAX_PER_HOUR) {
    return "rate-limited";
  }
  await db.query("UPDATE email_change_requests SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL", [user.id, now]);

  const token = randomBytes(32).toString("base64url");

  await db.query(
    `INSERT INTO email_change_requests (token_hash, user_id, new_email, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [hashToken(token), user.id, newEmail, new Date(now.getTime() + CHANGE_TTL_HOURS * 60 * 60 * 1000), now],
  );

  await mailer.send(
    simpleMail(
      { email: newEmail, name: user.name },
      "Подтвердите новый email — Чусофт встреча",
      [
        `Вы указали этот адрес как новый email в Чусофт встрече (сейчас: ${user.email}).`,
        `Чтобы завершить смену, откройте ссылку. Она действует ${CHANGE_TTL_HOURS} часа.`,
        "Если вы ничего не меняли, просто проигнорируйте письмо.",
      ],
      { label: "Подтвердить новый email", url: `${config.appUrl}/confirm-email-change?token=${token}` },
    ),
  );
  await mailer.send(
    simpleMail(user, "Запрошена смена email — Чусофт встреча", [
      `В вашем аккаунте Чусофт встречи запросили смену email на ${newEmail}.`,
      "Адрес сменится, только когда владелец нового адреса подтвердит его по ссылке из письма.",
      "Если это были не вы, срочно смените пароль в кабинете: для запроса нужен был текущий пароль.",
    ]),
  );

  return "sent";
}

export type ConfirmEmailChangeResult =
  | { status: "changed"; userId: string; email: string }
  | { status: "taken" }
  | { status: "invalid" };

/** Подтверждает смену по ссылке: новый адрес становится основным и сразу подтверждённым. */
export async function confirmEmailChange(
  db: Db,
  mailer: Mailer | undefined,
  token: string,
  now = new Date(),
): Promise<ConfirmEmailChangeResult> {
  const rows = await db.query<{ user_id: string; new_email: string }>(
    `UPDATE email_change_requests SET used_at = $2
      WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2
      RETURNING user_id::text AS user_id, new_email`,
    [hashToken(token), now],
  );
  const request = rows[0];

  if (!request) {
    return { status: "invalid" };
  }
  const before = await getUserById(db, request.user_id);

  if (!before) {
    return { status: "invalid" };
  }

  try {
    await db.query("UPDATE users SET email = $1, email_verified_at = $2 WHERE id = $3", [
      request.new_email,
      now,
      request.user_id,
    ]);
  } catch (error) {
    // Адрес успели занять между запросом и подтверждением (уникальный индекс).
    if ((error as { code?: string }).code === "23505") {
      return { status: "taken" };
    }
    throw error;
  }

  if (mailer) {
    try {
      await mailer.send(
        simpleMail(before, "Email изменён — Чусофт встреча", [
          `Email вашего аккаунта Чусофт встречи изменён на ${request.new_email}.`,
          "Теперь входите с новым адресом. Чеки и уведомления будут приходить туда же.",
          "Если это были не вы, срочно свяжитесь с поддержкой.",
        ]),
      );
    } catch (error) {
      console.error("email change notice failed", error);
    }
  }

  return { status: "changed", userId: request.user_id, email: request.new_email };
}

/** Адрес, который ждёт подтверждения (для показа в настройках). */
export async function getPendingEmailChange(db: Db, userId: string, now = new Date()): Promise<string | null> {
  const rows = await db.query<{ new_email: string }>(
    `SELECT new_email FROM email_change_requests
      WHERE user_id = $1 AND used_at IS NULL AND expires_at > $2
      ORDER BY created_at DESC LIMIT 1`,
    [userId, now],
  );

  return rows[0]?.new_email ?? null;
}
