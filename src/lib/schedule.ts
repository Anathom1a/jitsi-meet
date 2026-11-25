import { randomBytes } from "node:crypto";

import * as z from "zod";

import type { AppConfig } from "./config";
import type { Db } from "./db";
import { buildCalendar, type IcsEvent } from "./ics";
import { escapeHtml, type Mailer } from "./mailer";
import { generateRoomName, meetingUrl } from "./meet";
import { getRoomAccess, getRoomByUser } from "./personalRooms";
import type { TelegramClient } from "./telegram/client";
import { getLinkByUser } from "./telegram/linking";
import { hashToken, type User } from "./users";

/**
 * Запланированные встречи: приглашения участникам письмом iCalendar (Яндекс Почта показывает
 * кнопки «Пойду / Не пойду» и добавляет встречу в Яндекс Календарь), личная лента ICS для подписки
 * и напоминание организатору за REMINDER_MIN минут (Telegram, если подключён, иначе почта).
 */
export const MAX_GUESTS = 20;
/** Не больше стольких писем-приглашений в сутки на аккаунт (защита от рассылки спама). */
export const MAX_INVITES_PER_DAY = 100;
export const REMINDER_MIN = 15;
/** Московское время без перехода на летнее (UTC+3). */
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

export interface ScheduledMeeting {
  id: string;
  uid: string;
  title: string;
  room: string;
  startsAt: Date;
  durationMin: number;
  guests: string[];
  sequence: number;
  canceledAt: Date | null;
}

const COLUMNS = `id::text AS id, uid, title, room, starts_at AS "startsAt", duration_min AS "durationMin",
  guests, sequence, canceled_at AS "canceledAt"`;

/** «2026-12-01T10:30» (как в input datetime-local) по Москве → Date. */
export function parseMoscowDateTime(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);

  if (!m) {
    return null;
  }
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) - MSK_OFFSET_MS;

  return Number.isNaN(utc) ? null : new Date(utc);
}

export function formatMoscow(date: Date): string {
  return date.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "long", timeStyle: "short" });
}

export const ScheduleSchema = z.object({
  title: z.string().trim().min(1, { error: "Укажите название" }).max(120),
  startsAt: z.string(),
  durationMin: z.coerce.number().int().min(15).max(480),
  usePersonalRoom: z.boolean().default(false),
  guests: z.string().max(2000).default(""),
});

export type ScheduleInput = z.input<typeof ScheduleSchema>;

export type ScheduleResult =
  | { ok: true; meeting: ScheduledMeeting; invited: number }
  | { ok: false; field?: string; error: string };

function parseGuests(raw: string): { emails: string[] } | { error: string } {
  const emails = [ ...new Set(raw.split(/[\s,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean)) ];

  if (emails.length > MAX_GUESTS) {
    return { error: `Не больше ${MAX_GUESTS} участников в приглашении` };
  }
  const bad = emails.find(e => !z.email().safeParse(e).success);

  return bad ? { error: `Неверный email: ${bad}` } : { emails };
}

function toIcsEvent(config: AppConfig, meeting: ScheduledMeeting, organizer: User): IcsEvent {
  const url = meetingUrl(config, meeting.room);

  return {
    uid: meeting.uid,
    sequence: meeting.sequence,
    title: meeting.title,
    description: `Видеовстреча Чусофт встреча: ${url}\nОрганизатор входит через кабинет: ${config.appUrl}/meet/${meeting.room}`,
    url,
    startsAt: meeting.startsAt,
    durationMin: meeting.durationMin,
    organizer: { name: organizer.name, email: organizer.email },
    attendees: meeting.guests,
    canceled: meeting.canceledAt !== null,
    alarmMin: REMINDER_MIN,
  };
}

async function sendInvites(
  config: AppConfig,
  mailer: Mailer,
  meeting: ScheduledMeeting,
  organizer: User,
  method: "REQUEST" | "CANCEL",
): Promise<number> {
  const ics = buildCalendar([ toIcsEvent(config, meeting, organizer) ], { method });
  const url = meetingUrl(config, meeting.room);
  const when = formatMoscow(meeting.startsAt);
  const canceled = method === "CANCEL";
  let sent = 0;

  for (const to of meeting.guests) {
    try {
      await mailer.send({
        to,
        subject: canceled ? `Отменена: ${meeting.title}` : `Приглашение: ${meeting.title} — ${when}`,
        text: canceled
          ? `${organizer.name} отменил(а) встречу «${meeting.title}» (${when} по Москве).`
          : `${organizer.name} приглашает вас на видеовстречу «${meeting.title}».\n\nКогда: ${when} по Москве, ${meeting.durationMin} мин.\nСсылка: ${url}\n\nРегистрация не нужна — откройте ссылку в браузере.`,
        html: canceled
          ? `<p>${escapeHtml(organizer.name)} отменил(а) встречу «${escapeHtml(meeting.title)}» (${escapeHtml(when)} по Москве).</p>`
          : `<p>${escapeHtml(organizer.name)} приглашает вас на видеовстречу «${escapeHtml(meeting.title)}».</p>` +
            `<p>Когда: ${escapeHtml(when)} по Москве, ${meeting.durationMin} мин.</p>` +
            `<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;color:#fff;` +
            'border-radius:8px;text-decoration:none">Присоединиться</a></p>' +
            "<p style=\"color:#5b6475\">Регистрация не нужна — откройте ссылку в браузере.</p>",
        icalEvent: { method, content: ics, filename: canceled ? "cancel.ics" : "invite.ics" },
      });
      sent++;
    } catch (error) {
      console.error("invite failed", to, error);
    }
  }

  return sent;
}

async function invitesSentToday(db: Db, userId: string, now: Date): Promise<number> {
  const rows = await db.query<{ count: string }>(
    `SELECT COALESCE(sum(cardinality(guests)), 0)::text AS count FROM scheduled_meetings
      WHERE user_id = $1 AND created_at > $2`,
    [userId, new Date(now.getTime() - 24 * 60 * 60 * 1000)],
  );

  return Number(rows[0]?.count ?? 0);
}

/**
 * Планирует встречу и рассылает приглашения. Для приглашений нужен подтверждённый email
 * организатора — он указан в приглашении, на него отвечают участники.
 */
export async function scheduleMeeting(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  organizer: User,
  input: ScheduleInput,
  now = new Date(),
): Promise<ScheduleResult> {
  const parsed = ScheduleSchema.safeParse(input);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];

    return { ok: false, field: String(issue.path[0] ?? ""), error: issue.message };
  }
  const data = parsed.data;
  const startsAt = parseMoscowDateTime(data.startsAt);

  if (!startsAt) {
    return { ok: false, field: "startsAt", error: "Укажите дату и время" };
  }
  if (startsAt.getTime() < now.getTime() - 5 * 60_000) {
    return { ok: false, field: "startsAt", error: "Время уже прошло" };
  }
  const guests = parseGuests(data.guests);

  if ("error" in guests) {
    return { ok: false, field: "guests", error: guests.error };
  }
  if (guests.emails.length > 0 && !organizer.emailVerified) {
    return { ok: false, field: "guests", error: "Чтобы рассылать приглашения, подтвердите свой email" };
  }
  if (guests.emails.length > 0
      && (await invitesSentToday(db, organizer.id, now)) + guests.emails.length > MAX_INVITES_PER_DAY) {
    return { ok: false, field: "guests", error: `Не больше ${MAX_INVITES_PER_DAY} приглашений в сутки` };
  }
  let room = generateRoomName();

  if (data.usePersonalRoom) {
    const personal = await getRoomByUser(db, organizer.id);

    if (!personal) {
      return { ok: false, field: "usePersonalRoom", error: "Постоянная комната не закреплена" };
    }
    room = personal.name;
  } else if ((await getRoomAccess(db, room, organizer.id)).role === "guest") {
    room = generateRoomName();
  }
  const rows = await db.query<ScheduledMeeting>(
    `INSERT INTO scheduled_meetings (user_id, uid, title, room, starts_at, duration_min, guests, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
    [
      organizer.id,
      `${randomBytes(12).toString("hex")}@meet.chusoft.ru`,
      data.title,
      room,
      startsAt,
      data.durationMin,
      guests.emails,
      now,
    ],
  );
  const meeting = rows[0];
  const invited = mailer && guests.emails.length ? await sendInvites(config, mailer, meeting, organizer, "REQUEST") : 0;

  return { ok: true, meeting, invited };
}

/** Отменяет встречу; участникам уходит отмена (METHOD=CANCEL), календари её снимают. */
export async function cancelScheduledMeeting(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  organizer: User,
  id: string,
  now = new Date(),
): Promise<boolean> {
  if (!/^\d+$/.test(id)) {
    return false;
  }
  const rows = await db.query<ScheduledMeeting>(
    `UPDATE scheduled_meetings SET canceled_at = $3, sequence = sequence + 1
      WHERE id = $1 AND user_id = $2 AND canceled_at IS NULL RETURNING ${COLUMNS}`,
    [id, organizer.id, now],
  );

  if (!rows[0]) {
    return false;
  }
  if (mailer && rows[0].guests.length) {
    await sendInvites(config, mailer, rows[0], organizer, "CANCEL");
  }

  return true;
}

export async function listUpcoming(db: Db, userId: string, now = new Date()): Promise<ScheduledMeeting[]> {
  return db.query<ScheduledMeeting>(
    `SELECT ${COLUMNS} FROM scheduled_meetings
      WHERE user_id = $1 AND canceled_at IS NULL AND starts_at + (duration_min * interval '1 minute') > $2
      ORDER BY starts_at LIMIT 100`,
    [userId, now],
  );
}

export async function getScheduledMeeting(db: Db, userId: string, id: string): Promise<ScheduledMeeting | null> {
  if (!/^\d+$/.test(id)) {
    return null;
  }
  const rows = await db.query<ScheduledMeeting>(
    `SELECT ${COLUMNS} FROM scheduled_meetings WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );

  return rows[0] ?? null;
}

/** Файл .ics одной встречи (скачать и открыть в любом календаре). */
export function meetingIcs(config: AppConfig, meeting: ScheduledMeeting, organizer: User): string {
  return buildCalendar([ toIcsEvent(config, { ...meeting, guests: [] }, organizer) ], { method: "PUBLISH" });
}

/** Ссылка «Добавить в Google Календарь». */
export function googleCalendarUrl(config: AppConfig, meeting: ScheduledMeeting): string {
  const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const end = new Date(meeting.startsAt.getTime() + meeting.durationMin * 60_000);
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: meeting.title,
    dates: `${fmt(meeting.startsAt)}/${fmt(end)}`,
    details: `Видеовстреча: ${meetingUrl(config, meeting.room)}`,
    location: meetingUrl(config, meeting.room),
  });

  return `https://calendar.google.com/calendar/render?${params}`;
}

/** Создаёт (или пересоздаёт — старая ссылка перестаёт работать) личную ленту ICS. */
export async function rotateFeedToken(db: Db, userId: string): Promise<string> {
  const token = randomBytes(24).toString("base64url");

  await db.query(
    `INSERT INTO calendar_feeds (user_id, token_hash) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = now()`,
    [userId, hashToken(token)],
  );

  return token;
}

export async function hasFeed(db: Db, userId: string): Promise<boolean> {
  return (await db.query("SELECT 1 FROM calendar_feeds WHERE user_id = $1", [userId])).length > 0;
}

/** Лента ICS по токену: встречи за последние 30 дней и все будущие, включая отменённые (их календари снимут). */
export async function feedByToken(db: Db, config: AppConfig, token: string, now = new Date()): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) {
    return null;
  }
  const owners = await db.query<User>(
    `SELECT u.id::text AS id, u.email, u.name, (u.email_verified_at IS NOT NULL) AS "emailVerified"
       FROM calendar_feeds f JOIN users u ON u.id = f.user_id
      WHERE f.token_hash = $1 AND u.deleted_at IS NULL`,
    [hashToken(token)],
  );
  const owner = owners[0];

  if (!owner) {
    return null;
  }
  const meetings = await db.query<ScheduledMeeting>(
    `SELECT ${COLUMNS} FROM scheduled_meetings WHERE user_id = $1 AND starts_at > $2 ORDER BY starts_at LIMIT 500`,
    [owner.id, new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)],
  );

  return buildCalendar(
    meetings.map(m => toIcsEvent(config, { ...m, guests: [] }, owner)),
    { method: "PUBLISH", name: "Чусофт встреча", now },
  );
}

/**
 * Напоминания организаторам за REMINDER_MIN минут (cron). В Telegram, если он привязан,
 * иначе письмом. Каждая встреча — один раз.
 */
export async function sendReminders(
  db: Db,
  config: AppConfig,
  channels: { mailer?: Mailer; telegram?: TelegramClient },
  now = new Date(),
): Promise<number> {
  const due = await db.query<ScheduledMeeting & { userId: string; email: string; name: string }>(
    `SELECT ${COLUMNS.replace(/\bid::text/, "m.id::text")}, m.user_id::text AS "userId", u.email, u.name
       FROM scheduled_meetings m JOIN users u ON u.id = m.user_id
      WHERE m.canceled_at IS NULL AND m.reminder_sent_at IS NULL AND u.deleted_at IS NULL
        AND m.starts_at > $1 AND m.starts_at <= $2`,
    [now, new Date(now.getTime() + REMINDER_MIN * 60_000)],
  );
  let sent = 0;

  for (const m of due) {
    const claimed = await db.query(
      "UPDATE scheduled_meetings SET reminder_sent_at = $2 WHERE id = $1 AND reminder_sent_at IS NULL RETURNING 1",
      [m.id, now],
    );

    if (!claimed.length) {
      continue;
    }
    const minutes = Math.max(1, Math.round((m.startsAt.getTime() - now.getTime()) / 60_000));
    const organizerUrl = `${config.appUrl}/meet/${m.room}`;
    const link = channels.telegram ? await getLinkByUser(db, m.userId) : null;

    try {
      if (link && channels.telegram) {
        await channels.telegram.sendMessage({
          chatId: link.chatId,
          text: `⏰ Через ${minutes} мин: <b>${escapeHtml(m.title)}</b>`,
          buttons: [
            [ { text: "Войти организатором", url: organizerUrl } ],
            [ { text: "Ссылка для участников", url: meetingUrl(config, m.room) } ],
          ],
        });
      } else if (channels.mailer) {
        await channels.mailer.send({
          to: m.email,
          subject: `Через ${minutes} мин: ${m.title}`,
          text: `Здравствуйте, ${m.name}!\n\nВстреча «${m.title}» начнётся через ${minutes} мин.\nВойти организатором: ${organizerUrl}\nСсылка для участников: ${meetingUrl(config, m.room)}\n\n— Чусофт встреча`,
        });
      } else {
        continue;
      }
      sent++;
    } catch (error) {
      console.error("reminder failed", m.id, error);
    }
  }

  return sent;
}
