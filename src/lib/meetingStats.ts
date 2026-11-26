import * as z from "zod";

import type { Db } from "./db";

/**
 * Статистика встреч. События присылает Prosody (mod_chusoft_events в chusoft-meet):
 * joined / left / ended. Владелец встречи — первый участник с токеном кабинета
 * (context.user.id), для встраивания — владелец ключа API (id вида embed-<keyId>-…).
 */

/** Сколько хранить статистику. */
export const STATS_RETENTION_DAYS = 365;

const OccupantSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(200).optional(),
  user_id: z.string().max(100).optional(),
});

export const MeetingEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("joined"),
    meeting: z.string().min(1).max(100),
    room: z.string().min(1).max(200),
    ts: z.number().int().positive(),
    occupant: OccupantSchema,
  }),
  z.object({
    type: z.literal("left"),
    meeting: z.string().min(1).max(100),
    room: z.string().min(1).max(200),
    ts: z.number().int().positive(),
    occupant: OccupantSchema.pick({ id: true }),
  }),
  z.object({
    type: z.literal("ended"),
    meeting: z.string().min(1).max(100),
    room: z.string().min(1).max(200),
    ts: z.number().int().positive(),
    /** История общего чата, если организатор включил её сохранение (признак chat-history в JWT). */
    chat: z
      .array(z.object({ ts: z.number().int().positive(), name: z.string().max(200).optional(), text: z.string().min(1).max(2000) }))
      .max(2000)
      .optional(),
  }),
]);

export type MeetingEvent = z.infer<typeof MeetingEventSchema>;

/** Стук гостя в зал ожидания (mod_chusoft_lobby): в статистику не идёт. */
export const KnockEventSchema = z.object({
  type: z.literal("knock"),
  room: z.string().min(1).max(200),
  ts: z.number().int().positive(),
  knock: z.object({ id: z.string().regex(/^k[A-Za-z0-9]{1,40}$/), name: z.string().min(1).max(200) }),
});

/** Аккаунт кабинета по id из токена: «42» — пользователь, «embed-7-…» — владелец ключа 7. */
async function resolveOwner(db: Db, tokenUserId: string | undefined): Promise<string | null> {
  if (!tokenUserId) {
    return null;
  }
  const embed = /^embed-(\d+)-/.exec(tokenUserId);
  const rows = embed
    ? await db.query<{ id: string }>("SELECT user_id::text AS id FROM api_keys WHERE id = $1", [embed[1]])
    : /^\d+$/.test(tokenUserId)
      ? await db.query<{ id: string }>("SELECT id::text AS id FROM users WHERE id = $1 AND deleted_at IS NULL", [
          tokenUserId,
        ])
      : [];

  return rows[0]?.id ?? null;
}

/** Записывает событие. Повторная доставка того же события безопасна. */
export async function recordMeetingEvent(db: Db, event: MeetingEvent): Promise<void> {
  const at = new Date(event.ts * 1000);

  if (event.type === "joined") {
    const meeting = await db.query<{ id: string }>(
      `INSERT INTO meetings (meeting_key, room, started_at) VALUES ($1, $2, $3)
       ON CONFLICT (meeting_key) DO UPDATE SET started_at = LEAST(meetings.started_at, EXCLUDED.started_at)
       RETURNING id::text AS id`,
      [event.meeting, event.room, at],
    );
    const meetingId = meeting[0].id;
    const owner = await resolveOwner(db, event.occupant.user_id);

    if (owner) {
      await db.query("UPDATE meetings SET owner_user_id = $2 WHERE id = $1 AND owner_user_id IS NULL", [
        meetingId,
        owner,
      ]);
    }
    const participantUserId = event.occupant.user_id && /^\d+$/.test(event.occupant.user_id)
      ? event.occupant.user_id
      : null;

    await db.query(
      `INSERT INTO meeting_participants (meeting_id, occupant_key, name, user_id, joined_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (meeting_id, occupant_key) DO UPDATE SET
         name = COALESCE(EXCLUDED.name, meeting_participants.name),
         joined_at = LEAST(meeting_participants.joined_at, EXCLUDED.joined_at),
         left_at = NULL`,
      [meetingId, event.occupant.id, event.occupant.name ?? null, participantUserId, at],
    );
    await db.query(
      `UPDATE meetings SET peak_participants = GREATEST(peak_participants,
         (SELECT count(*) FROM meeting_participants WHERE meeting_id = $1 AND left_at IS NULL))
       WHERE id = $1`,
      [meetingId],
    );

    return;
  }

  const rows = await db.query<{ id: string }>("SELECT id::text AS id FROM meetings WHERE meeting_key = $1", [
    event.meeting,
  ]);
  const meetingId = rows[0]?.id;

  if (!meetingId) {
    return;
  }
  if (event.type === "left") {
    await db.query(
      `UPDATE meeting_participants SET left_at = $3
        WHERE meeting_id = $1 AND occupant_key = $2 AND left_at IS NULL`,
      [meetingId, event.occupant.id, at],
    );

    return;
  }
  await db.query("UPDATE meetings SET ended_at = COALESCE(ended_at, $2) WHERE id = $1", [meetingId, at]);
  await db.query("UPDATE meeting_participants SET left_at = $2 WHERE meeting_id = $1 AND left_at IS NULL", [
    meetingId,
    at,
  ]);
}

export interface MeetingSummary {
  id: string;
  room: string;
  startedAt: Date;
  endedAt: Date | null;
  durationMin: number;
  participants: number;
  peakParticipants: number;
}

export interface StatsReport {
  meetings: MeetingSummary[];
  totals: {
    meetings: number;
    totalMinutes: number;
    participantMinutes: number;
    uniqueParticipants: number;
  };
}

/** Отчёт по встречам аккаунта, начавшимся в [from, to). Длительность незавершённых — до now. */
export async function getStatsReport(db: Db, userId: string, from: Date, to: Date, now = new Date()): Promise<StatsReport> {
  const meetings = await db.query<{
    id: string;
    room: string;
    started_at: Date;
    ended_at: Date | null;
    peak: number;
    participants: string;
  }>(
    `SELECT m.id::text AS id, m.room, m.started_at, m.ended_at, m.peak_participants AS peak,
            (SELECT count(*) FROM meeting_participants p WHERE p.meeting_id = m.id)::text AS participants
       FROM meetings m
      WHERE m.owner_user_id = $1 AND m.started_at >= $2 AND m.started_at < $3
      ORDER BY m.started_at DESC`,
    [userId, from, to],
  );
  const totals = await db.query<{ participant_minutes: string; unique_participants: string }>(
    `SELECT COALESCE(sum(EXTRACT(EPOCH FROM (COALESCE(p.left_at, m.ended_at, $4) - p.joined_at)) / 60), 0)::text
              AS participant_minutes,
            count(DISTINCT COALESCE(p.user_id::text, NULLIF(p.name, ''), p.occupant_key))::text AS unique_participants
       FROM meetings m JOIN meeting_participants p ON p.meeting_id = m.id
      WHERE m.owner_user_id = $1 AND m.started_at >= $2 AND m.started_at < $3`,
    [userId, from, to, now],
  );
  const summaries = meetings.map(m => {
    const end = m.ended_at ?? now;

    return {
      id: m.id,
      room: m.room,
      startedAt: m.started_at,
      endedAt: m.ended_at,
      durationMin: Math.max(0, Math.round((end.getTime() - m.started_at.getTime()) / 60_000)),
      participants: Number(m.participants),
      peakParticipants: Number(m.peak),
    };
  });

  return {
    meetings: summaries,
    totals: {
      meetings: summaries.length,
      totalMinutes: summaries.reduce((s, m) => s + m.durationMin, 0),
      participantMinutes: Math.round(Number(totals[0]?.participant_minutes ?? 0)),
      uniqueParticipants: Number(totals[0]?.unique_participants ?? 0),
    },
  };
}

export interface ParticipantRow {
  name: string | null;
  joinedAt: Date;
  leftAt: Date | null;
  minutes: number;
  isAccount: boolean;
}

/** Участники встречи — только для её владельца. */
export async function getMeetingParticipants(
  db: Db,
  userId: string,
  meetingId: string,
  now = new Date(),
): Promise<ParticipantRow[] | null> {
  if (!/^\d+$/.test(meetingId)) {
    return null;
  }
  const owned = await db.query<{ ended_at: Date | null }>(
    "SELECT ended_at FROM meetings WHERE id = $1 AND owner_user_id = $2",
    [meetingId, userId],
  );

  if (!owned[0]) {
    return null;
  }
  const rows = await db.query<{ name: string | null; joined_at: Date; left_at: Date | null; user_id: string | null }>(
    `SELECT name, joined_at, left_at, user_id::text AS user_id FROM meeting_participants
      WHERE meeting_id = $1 ORDER BY joined_at`,
    [meetingId],
  );

  return rows.map(r => ({
    name: r.name,
    joinedAt: r.joined_at,
    leftAt: r.left_at,
    minutes: Math.max(0, Math.round(((r.left_at ?? owned[0].ended_at ?? now).getTime() - r.joined_at.getTime()) / 60_000)),
    isAccount: r.user_id !== null,
  }));
}

function csvCell(value: string | number): string {
  const s = String(value);

  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function moscow(date: Date | null): string {
  return date
    ? date.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "short" })
    : "";
}

/**
 * CSV для Excel: UTF-8 с BOM (иначе русские буквы ломаются), разделитель «;»
 * (так русский Excel открывает файл по двойному клику), время московское.
 */
export function statsToCsv(report: StatsReport): string {
  const header = [ "Дата начала", "Окончание", "Комната", "Длительность, мин", "Участников", "Максимум одновременно" ];
  const lines = report.meetings.map(m =>
    [ moscow(m.startedAt), moscow(m.endedAt), m.room, m.durationMin, m.participants, m.peakParticipants ]
      .map(csvCell)
      .join(";"),
  );

  return `﻿${[ header.join(";"), ...lines ].join("\r\n")}\r\n`;
}

/** Удаляет статистику старше срока хранения (cron). */
export async function pruneMeetingStats(db: Db, now = new Date()): Promise<number> {
  const rows = await db.query("DELETE FROM meetings WHERE started_at < $1 RETURNING 1", [
    new Date(now.getTime() - STATS_RETENTION_DAYS * 24 * 60 * 60 * 1000),
  ]);

  return rows.length;
}

/** При удалении аккаунта: его встречи удаляются, в чужих встречах имя обезличивается. */
export async function eraseUserMeetingData(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM meetings WHERE owner_user_id = $1", [userId]);
  await db.query(
    "UPDATE meeting_participants SET name = 'Удалённый пользователь', user_id = NULL WHERE user_id = $1",
    [userId],
  );
}
