import { randomBytes } from "node:crypto";

import type { Db } from "../db";
import { hashToken } from "../users";

/** Сколько живёт ссылка привязки. */
export const LINK_TTL_MIN = 10;

export interface TelegramLink {
  userId: string;
  chatId: number;
  username: string | null;
}

/**
 * Одноразовый токен для ссылки t.me/<бот>?start=<token>. Telegram ограничивает параметр start
 * 64 символами [A-Za-z0-9_-]; base64url от 24 байт — 32 символа.
 */
export async function createLinkToken(db: Db, userId: string, now = new Date()): Promise<string> {
  const token = randomBytes(24).toString("base64url");

  await db.query("UPDATE telegram_link_tokens SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL", [userId, now]);
  await db.query(
    "INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4)",
    [hashToken(token), userId, new Date(now.getTime() + LINK_TTL_MIN * 60_000), now],
  );

  return token;
}

export type LinkResult = { linked: true; userId: string } | { linked: false; reason: "invalid" };

/**
 * Привязывает чат к аккаунту по токену из /start. Чат, привязанный к другому аккаунту,
 * перепривязывается; у аккаунта остаётся один чат.
 */
export async function consumeLinkToken(
  db: Db,
  token: string,
  chat: { chatId: number; username?: string },
  now = new Date(),
): Promise<LinkResult> {
  const rows = await db.query<{ user_id: string }>(
    `UPDATE telegram_link_tokens SET used_at = $2
      WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2
      RETURNING user_id::text AS user_id`,
    [hashToken(token), now],
  );
  const userId = rows[0]?.user_id;

  if (!userId) {
    return { linked: false, reason: "invalid" };
  }
  await db.query("DELETE FROM telegram_links WHERE chat_id = $1 OR user_id = $2", [chat.chatId, userId]);
  await db.query("INSERT INTO telegram_links (user_id, chat_id, username, linked_at) VALUES ($1, $2, $3, $4)", [
    userId,
    chat.chatId,
    chat.username ?? null,
    now,
  ]);

  return { linked: true, userId };
}

export async function getLinkByChat(db: Db, chatId: number): Promise<TelegramLink | null> {
  const rows = await db.query<TelegramLink>(
    `SELECT user_id::text AS "userId", chat_id::float8 AS "chatId", username FROM telegram_links WHERE chat_id = $1`,
    [chatId],
  );

  return rows[0] ?? null;
}

export async function getLinkByUser(db: Db, userId: string): Promise<TelegramLink | null> {
  const rows = await db.query<TelegramLink>(
    `SELECT user_id::text AS "userId", chat_id::float8 AS "chatId", username FROM telegram_links WHERE user_id = $1`,
    [userId],
  );

  return rows[0] ?? null;
}

export async function unlinkTelegram(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM telegram_links WHERE user_id = $1", [userId]);
}
