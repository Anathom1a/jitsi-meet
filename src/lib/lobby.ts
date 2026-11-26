import { randomBytes } from "node:crypto";

import { roomOwner } from "./branding";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { type NotifyChannels, notifyUser } from "./notifyUser";
import { hashToken } from "./users";

/**
 * «Гость ждёт в зале ожидания». mod_chusoft_lobby присылает стук гостя (событие knock), кабинет пишет владельцу
 * комнаты в Telegram / MAX / VK с кнопкой «Пустить» — ссылкой на страницу кабинета /lobby/<токен>. Там владелец
 * (после входа) нажимает «Пустить», кабинет просит Prosody (mod_chusoft_lobby_http) выдать гостю членство.
 */

/** Сколько живёт кнопка «Пустить». */
export const KNOCK_TTL_MIN = 30;

export interface Knock {
  room: string;
  knockId: string;
  name: string;
  ownerUserId: string;
  createdAt: Date;
  approvedAt: Date | null;
}

export async function handleKnock(
  db: Db,
  config: AppConfig,
  channels: NotifyChannels,
  event: { room: string; knock: { id: string; name: string } },
  now = new Date(),
): Promise<{ notified: number } | null> {
  const owner = await roomOwner(db, event.room, now);

  if (!owner) {
    return null;
  }
  const token = randomBytes(24).toString("base64url");
  const inserted = await db.query(
    `INSERT INTO lobby_knocks (token_hash, room, knock_id, name, owner_user_id, created_at) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (room, knock_id) DO NOTHING RETURNING 1`,
    [hashToken(token), event.room, event.knock.id, event.knock.name.slice(0, 200), owner, now],
  );

  if (!inserted.length) {
    return { notified: 0 };
  }
  const notified = await notifyUser(db, channels, owner, {
    text: `🚪 ${event.knock.name} ждёт в зале ожидания комнаты «${event.room}».`,
    buttons: [
      [ { text: "Пустить", url: `${config.appUrl}/lobby/${token}` } ],
      [ { text: "Войти во встречу", url: `${config.appUrl}/meet/${event.room}` } ],
    ],
  });

  return { notified };
}

export async function getKnock(db: Db, token: string, now = new Date()): Promise<Knock | null> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) {
    return null;
  }
  const rows = await db.query<Knock>(
    `SELECT room, knock_id AS "knockId", name, owner_user_id::text AS "ownerUserId", created_at AS "createdAt",
            approved_at AS "approvedAt"
       FROM lobby_knocks WHERE token_hash = $1 AND created_at > $2`,
    [hashToken(token), new Date(now.getTime() - KNOCK_TTL_MIN * 60_000)],
  );

  return rows[0] ?? null;
}

export type ApproveResult = "approved" | "gone" | "forbidden" | "unavailable";

/** Впускает гостя: запрос к Prosody (MEET_LOBBY_URL) с секретом MEET_EVENTS_SECRET. */
export async function approveKnock(
  db: Db,
  config: AppConfig,
  userId: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  now = new Date(),
): Promise<ApproveResult> {
  const knock = await getKnock(db, token, now);

  if (!knock) {
    return "gone";
  }
  if (knock.ownerUserId !== userId) {
    return "forbidden";
  }
  if (knock.approvedAt) {
    return "approved";
  }
  if (!config.meetLobbyUrl || !config.meetEventsSecret) {
    return "unavailable";
  }
  try {
    const res = await fetchImpl(config.meetLobbyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.meetEventsSecret}` },
      body: JSON.stringify({ room: knock.room, knock: knock.knockId }),
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 404) {
      return "gone";
    }
    if (!res.ok) {
      return "unavailable";
    }
  } catch {
    return "unavailable";
  }
  await db.query("UPDATE lobby_knocks SET approved_at = $2 WHERE token_hash = $1", [hashToken(token), now]);

  return "approved";
}

export async function pruneKnocks(db: Db, now = new Date()): Promise<number> {
  const rows = await db.query("DELETE FROM lobby_knocks WHERE created_at < $1 RETURNING 1", [new Date(now.getTime() - 24 * 60 * 60_000)]);

  return rows.length;
}
