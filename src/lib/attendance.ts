import type { Db } from "./db";

/**
 * Журнал посещаемости (для школ, репетиторов, планёрок): по встречам организатора в комнате за период —
 * таблица «участник × встреча» с минутами присутствия, как классный журнал. Строится по событиям
 * mod_chusoft_events (joined/left). Участник узнаётся по аккаунту кабинета, иначе по имени во встрече:
 * переподключения в одной встрече складываются.
 */

export interface AttendanceMeeting {
  id: string;
  room: string;
  startedAt: Date;
  durationMin: number;
}

export interface AttendanceRow {
  key: string;
  name: string;
  /** id встречи → минут присутствия */
  minutes: Record<string, number>;
  /** первый вход в каждой встрече */
  firstJoin: Record<string, Date>;
  attended: number;
  totalMinutes: number;
}

export interface AttendanceJournal {
  meetings: AttendanceMeeting[];
  rows: AttendanceRow[];
}

/** Комнаты организатора, где были встречи за период, — для выбора в журнале. */
export async function attendanceRooms(db: Db, userId: string, from: Date, to: Date): Promise<string[]> {
  const rows = await db.query<{ room: string }>(
    `SELECT room FROM meetings WHERE owner_user_id = $1 AND started_at >= $2 AND started_at < $3
      GROUP BY room ORDER BY max(started_at) DESC LIMIT 100`,
    [userId, from, to],
  );

  return rows.map(r => r.room);
}

export async function attendanceJournal(
  db: Db,
  userId: string,
  options: { room?: string | null; from: Date; to: Date },
  now = new Date(),
): Promise<AttendanceJournal> {
  const meetings = await db.query<{ id: string; room: string; startedAt: Date; endedAt: Date | null }>(
    `SELECT id::text AS id, room, started_at AS "startedAt", ended_at AS "endedAt" FROM meetings
      WHERE owner_user_id = $1 AND started_at >= $2 AND started_at < $3 AND ($4::text IS NULL OR room = $4)
      ORDER BY started_at LIMIT 200`,
    [userId, options.from, options.to, options.room ?? null],
  );

  if (!meetings.length) {
    return { meetings: [], rows: [] };
  }
  const participants = await db.query<{ meetingId: string; key: string; name: string | null; joinedAt: Date; minutes: number }>(
    `SELECT p.meeting_id::text AS "meetingId",
            COALESCE('u' || p.user_id::text, 'n' || lower(trim(NULLIF(p.name, ''))), 'o' || p.occupant_key) AS key,
            p.name, p.joined_at AS "joinedAt",
            EXTRACT(EPOCH FROM (COALESCE(p.left_at, m.ended_at, $2) - p.joined_at)) / 60 AS minutes
       FROM meeting_participants p JOIN meetings m ON m.id = p.meeting_id
      WHERE p.meeting_id = ANY($1::bigint[])
      ORDER BY p.joined_at`,
    [meetings.map(m => m.id), now],
  );
  const rows = new Map<string, AttendanceRow>();

  for (const p of participants) {
    const row = rows.get(p.key) ?? { key: p.key, name: "", minutes: {}, firstJoin: {}, attended: 0, totalMinutes: 0 };

    row.name = p.name?.trim() || row.name || "Без имени";
    row.minutes[p.meetingId] = (row.minutes[p.meetingId] ?? 0) + Math.max(0, Number(p.minutes));
    if (!row.firstJoin[p.meetingId]) {
      row.firstJoin[p.meetingId] = p.joinedAt;
    }
    rows.set(p.key, row);
  }
  for (const row of rows.values()) {
    for (const id of Object.keys(row.minutes)) {
      row.minutes[id] = Math.round(row.minutes[id]);
    }
    row.attended = Object.keys(row.minutes).length;
    row.totalMinutes = Object.values(row.minutes).reduce((s, m) => s + m, 0);
  }

  return {
    meetings: meetings.map(m => ({
      id: m.id,
      room: m.room,
      startedAt: m.startedAt,
      durationMin: Math.max(0, Math.round(((m.endedAt ?? now).getTime() - m.startedAt.getTime()) / 60_000)),
    })),
    rows: [...rows.values()].sort((a, b) => b.attended - a.attended || a.name.localeCompare(b.name, "ru")),
  };
}

function cell(value: string | number): string {
  const s = String(value).replace(/^[=+\-@\t]/, "'$&");

  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function moscow(date: Date): string {
  return date.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "short" });
}

/** CSV для Excel (BOM, «;»): строка — участник, столбец — встреча, в ячейке минуты присутствия или «н». */
export function attendanceCsv(journal: AttendanceJournal): string {
  const header = ["Участник", ...journal.meetings.map(m => `${moscow(m.startedAt)} ${m.room}`), "Посещено встреч", "Всего минут"];
  const lines = journal.rows.map(r =>
    [r.name, ...journal.meetings.map(m => (m.id in r.minutes ? r.minutes[m.id] : "н")), r.attended, r.totalMinutes]
      .map(cell)
      .join(";"),
  );

  return `﻿${[header.map(cell).join(";"), ...lines].join("\r\n")}\r\n`;
}
