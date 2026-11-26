import type { AppConfig } from "./config";
import { notifyCrmChat } from "./crm";
import type { Db } from "./db";
import type { Mailer } from "./mailer";
import { getMeetingParticipants } from "./meetingStats";
import { renderMail, sendSafely } from "./notifications";
import { getUserById } from "./users";

/**
 * Настройки встреч организатора, история чата и итоги встречи письмом.
 *
 * История чата: организатор включает «Сохранять чат встреч», кабинет кладёт в его JWT признак chat-history,
 * mod_chusoft_events собирает общий чат и присылает его с событием ended. Хранится вместе со статистикой (год).
 * Итоги: после встречи организатор получает письмо — длительность, участники, чат; если встреча создана из
 * карточки CRM, чат уходит и туда.
 */

/** Итоги не шлём для «пустых» встреч: короче минуты или без собеседника. */
export const SUMMARY_MIN_MINUTES = 2;
export const SUMMARY_MIN_PARTICIPANTS = 2;
/** Сколько сообщений чата показывать в письме (полная история — в кабинете). */
export const SUMMARY_CHAT_LINES = 100;

export interface MeetingSettings {
  saveChat: boolean;
  meetingSummary: boolean;
}

export const DEFAULT_MEETING_SETTINGS: MeetingSettings = { saveChat: false, meetingSummary: true };

export async function getMeetingSettings(db: Db, userId: string): Promise<MeetingSettings> {
  const rows = await db.query<MeetingSettings>(
    `SELECT save_chat AS "saveChat", meeting_summary AS "meetingSummary" FROM meeting_settings WHERE user_id = $1`,
    [userId],
  );

  return rows[0] ?? DEFAULT_MEETING_SETTINGS;
}

export async function saveMeetingSettings(db: Db, userId: string, settings: MeetingSettings): Promise<void> {
  await db.query(
    `INSERT INTO meeting_settings (user_id, save_chat, meeting_summary) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET save_chat = EXCLUDED.save_chat, meeting_summary = EXCLUDED.meeting_summary`,
    [userId, settings.saveChat, settings.meetingSummary],
  );
}

export interface ChatMessage {
  ts: Date;
  name: string | null;
  text: string;
}

/** Сохраняет чат встречи, если владелец встречи включил сохранение (второй рубеж после JWT). */
export async function storeMeetingChat(
  db: Db,
  meetingKey: string,
  messages: Array<{ ts: number; name?: string; text: string }>,
): Promise<number> {
  const rows = await db.query<{ id: string; owner: string | null }>(
    "SELECT id::text AS id, owner_user_id::text AS owner FROM meetings WHERE meeting_key = $1",
    [meetingKey],
  );
  const meeting = rows[0];

  if (!meeting?.owner || !messages.length || !(await getMeetingSettings(db, meeting.owner)).saveChat) {
    return 0;
  }
  const existing = await db.query("SELECT 1 FROM meeting_chat WHERE meeting_id = $1 LIMIT 1", [meeting.id]);

  if (existing.length) {
    // повторная доставка события ended
    return 0;
  }
  for (const m of messages) {
    await db.query("INSERT INTO meeting_chat (meeting_id, ts, name, text) VALUES ($1, $2, $3, $4)", [
      meeting.id,
      new Date(m.ts * 1000),
      m.name ?? null,
      m.text,
    ]);
  }

  return messages.length;
}

/** Чат встречи — только для её владельца. */
export async function getMeetingChat(db: Db, userId: string, meetingId: string): Promise<ChatMessage[] | null> {
  if (!/^\d+$/.test(meetingId)) {
    return null;
  }
  const owned = await db.query("SELECT 1 FROM meetings WHERE id = $1 AND owner_user_id = $2", [meetingId, userId]);

  if (!owned.length) {
    return null;
  }

  return db.query<ChatMessage>("SELECT ts, name, text FROM meeting_chat WHERE meeting_id = $1 ORDER BY ts, id", [meetingId]);
}

function time(date: Date): string {
  return date.toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit" });
}

export function chatToText(chat: ChatMessage[]): string {
  return chat.map(m => `[${time(m.ts)}] ${m.name || "Без имени"}: ${m.text}`).join("\n");
}

/**
 * После встречи: письмо организатору с итогами (если он не отключил) и чат в карточку CRM.
 * Вызывается на событие ended; повторная доставка не шлёт второе письмо.
 */
export async function afterMeetingEnded(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  meetingKey: string,
  now = new Date(),
): Promise<{ mailed: boolean; crm: number }> {
  const claimed = await db.query<{ id: string; owner: string | null; room: string; startedAt: Date; endedAt: Date | null }>(
    `UPDATE meetings SET summary_sent_at = $2 WHERE meeting_key = $1 AND summary_sent_at IS NULL
     RETURNING id::text AS id, owner_user_id::text AS owner, room, started_at AS "startedAt", ended_at AS "endedAt"`,
    [meetingKey, now],
  );
  const meeting = claimed[0];

  if (!meeting?.owner) {
    return { mailed: false, crm: 0 };
  }
  const chat = (await getMeetingChat(db, meeting.owner, meeting.id)) ?? [];
  const crm = chat.length ? await notifyCrmChat(db, config, meeting.room, chatToText(chat)) : 0;
  const participants = (await getMeetingParticipants(db, meeting.owner, meeting.id, now)) ?? [];
  const minutes = Math.round(((meeting.endedAt ?? now).getTime() - meeting.startedAt.getTime()) / 60_000);
  const user = await getUserById(db, meeting.owner);

  if (
    !user ||
    !(await getMeetingSettings(db, meeting.owner)).meetingSummary ||
    minutes < SUMMARY_MIN_MINUTES ||
    participants.length < SUMMARY_MIN_PARTICIPANTS
  ) {
    return { mailed: false, crm };
  }
  const when = meeting.startedAt.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "long", timeStyle: "short" });
  const lines = [
    `Встреча «${meeting.room}» ${when} (МСК) длилась ${minutes} мин.`,
    `Участники (${participants.length}):\n${participants
      .map(p => `• ${p.name || "Без имени"} — ${time(p.joinedAt)}–${p.leftAt ? time(p.leftAt) : "до конца"}, ${p.minutes} мин`)
      .join("\n")}`,
    ...(chat.length
      ? [
          `Чат встречи${chat.length > SUMMARY_CHAT_LINES ? ` (первые ${SUMMARY_CHAT_LINES} из ${chat.length} сообщений)` : ""}:\n` +
            chatToText(chat.slice(0, SUMMARY_CHAT_LINES)),
        ]
      : []),
    "Отключить такие письма можно в кабинете: «Настройки» → «Встречи».",
  ];

  await sendSafely(
    mailer,
    renderMail(user, `Итоги встречи ${meeting.room}`, lines, {
      label: "Открыть в кабинете",
      url: `${config.appUrl}/account/stats?period=30&meeting=${meeting.id}#participants`,
    }),
  );

  return { mailed: true, crm };
}
