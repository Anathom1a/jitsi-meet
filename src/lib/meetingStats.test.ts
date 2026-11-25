import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteAccount } from "./accountDeletion";
import { createApiKey } from "./apiKeys";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import {
  getMeetingParticipants,
  getStatsReport,
  type MeetingEvent,
  MeetingEventSchema,
  pruneMeetingStats,
  recordMeetingEvent,
  statsToCsv,
} from "./meetingStats";
import { DAY_MS } from "./subscription";
import { createUser, type User } from "./users";

const T0 = 1_764_064_800; // 2025-11-25 10:00 UTC
const sec = (min: number) => T0 + min * 60;
const range = { from: new Date((T0 - 3600) * 1000), to: new Date((T0 + 86400) * 1000) };

let db: Db;
let anna: User;
let boris: User;

async function ev(event: MeetingEvent) {
  await recordMeetingEvent(db, MeetingEventSchema.parse(event));
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  anna = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
  boris = (await createUser(db, { email: "boris@example.ru", name: "Борис", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

async function typicalMeeting() {
  await ev({ type: "joined", meeting: "m1", room: "planerka", ts: sec(0), occupant: { id: "o1", name: "Анна", user_id: anna.id } });
  await ev({ type: "joined", meeting: "m1", room: "planerka", ts: sec(2), occupant: { id: "o2", name: "Гость 1" } });
  await ev({ type: "joined", meeting: "m1", room: "planerka", ts: sec(5), occupant: { id: "o3", name: "Гость 2" } });
  await ev({ type: "left", meeting: "m1", room: "planerka", ts: sec(20), occupant: { id: "o3" } });
  await ev({ type: "ended", meeting: "m1", room: "planerka", ts: sec(30) });
}

describe("meeting statistics", () => {
  it("builds a report for the organizer", async () => {
    await typicalMeeting();
    const report = await getStatsReport(db, anna.id, range.from, range.to);

    expect(report.meetings).toHaveLength(1);
    expect(report.meetings[0]).toMatchObject({ room: "planerka", durationMin: 30, participants: 3, peakParticipants: 3 });
    // 30 + 28 + 15 участник-минут
    expect(report.totals).toEqual({ meetings: 1, totalMinutes: 30, participantMinutes: 73, uniqueParticipants: 3 });
    expect((await getStatsReport(db, boris.id, range.from, range.to)).meetings).toHaveLength(0);
  });

  it("participants are visible only to the owner", async () => {
    await typicalMeeting();
    const { meetings } = await getStatsReport(db, anna.id, range.from, range.to);
    const rows = await getMeetingParticipants(db, anna.id, meetings[0].id);

    expect(rows?.map(r => [ r.name, r.minutes, r.isAccount ])).toEqual([
      [ "Анна", 30, true ],
      [ "Гость 1", 28, false ],
      [ "Гость 2", 15, false ],
    ]);
    expect(await getMeetingParticipants(db, boris.id, meetings[0].id)).toBeNull();
  });

  it("the first token holder becomes the owner, even if guests came first", async () => {
    await ev({ type: "joined", meeting: "m2", room: "sales", ts: sec(0), occupant: { id: "g", name: "Гость" } });
    await ev({ type: "joined", meeting: "m2", room: "sales", ts: sec(1), occupant: { id: "b", name: "Борис", user_id: boris.id } });
    await ev({ type: "joined", meeting: "m2", room: "sales", ts: sec(2), occupant: { id: "a", name: "Анна", user_id: anna.id } });

    expect((await getStatsReport(db, boris.id, range.from, range.to)).meetings).toHaveLength(1);
    expect((await getStatsReport(db, anna.id, range.from, range.to)).meetings).toHaveLength(0);
  });

  it("embedded meetings belong to the API key owner", async () => {
    const key = await createApiKey(db, anna.id, "Сайт");

    if ("error" in key) {
      throw new Error(key.error);
    }
    await ev({
      type: "joined", meeting: "m3", room: `c${anna.id}-lesson`, ts: sec(0),
      occupant: { id: "e1", name: "Ученик", user_id: `embed-${key.apiKey.id}-ab12cd34` },
    });
    expect((await getStatsReport(db, anna.id, range.from, range.to)).meetings[0].room).toBe(`c${anna.id}-lesson`);
  });

  it("repeated delivery and rejoining do not double count", async () => {
    await typicalMeeting();
    await typicalMeeting();
    const { meetings, totals } = await getStatsReport(db, anna.id, range.from, range.to);

    expect(meetings).toHaveLength(1);
    expect(totals.participantMinutes).toBe(73);
  });

  it("a running meeting counts until now", async () => {
    await ev({ type: "joined", meeting: "m4", room: "live", ts: sec(0), occupant: { id: "a", name: "Анна", user_id: anna.id } });
    const report = await getStatsReport(db, anna.id, range.from, range.to, new Date(sec(12) * 1000));

    expect(report.meetings[0]).toMatchObject({ endedAt: null, durationMin: 12 });
  });

  it("ignores events for unknown meetings and validates payloads", async () => {
    await ev({ type: "left", meeting: "nope", room: "x", ts: sec(0), occupant: { id: "o" } });
    await ev({ type: "ended", meeting: "nope", room: "x", ts: sec(0) });
    expect(MeetingEventSchema.safeParse({ type: "joined", meeting: "m", room: "r", ts: 1 }).success).toBe(false);
    expect(MeetingEventSchema.safeParse({ type: "boom" }).success).toBe(false);
  });

  it("exports CSV for Excel", async () => {
    await typicalMeeting();
    await ev({ type: "joined", meeting: "m5", room: 'a;b"c', ts: sec(40), occupant: { id: "a", user_id: anna.id } });
    const csv = statsToCsv(await getStatsReport(db, anna.id, range.from, range.to, new Date(sec(45) * 1000)));

    expect(csv.startsWith("﻿Дата начала;Окончание;Комната")).toBe(true);
    expect(csv).toContain(";planerka;30;3;3\r\n");
    expect(csv).toContain(';"a;b""c";5;1;1\r\n');
    expect(csv).toContain("25.11.2025, 13:00"); // московское время (UTC+3)
  });

  it("prunes old statistics", async () => {
    await typicalMeeting();
    expect(await pruneMeetingStats(db, new Date(sec(0) * 1000 + 366 * DAY_MS))).toBe(1);
  });

  it("account deletion removes own meetings and anonymizes the user elsewhere", async () => {
    await typicalMeeting();
    await ev({ type: "joined", meeting: "m6", room: "boris-room", ts: sec(0), occupant: { id: "b", name: "Борис", user_id: boris.id } });
    await ev({ type: "joined", meeting: "m6", room: "boris-room", ts: sec(1), occupant: { id: "a", name: "Анна", user_id: anna.id } });

    await deleteAccount(db, undefined, {} as AppConfig, anna, "secret123");

    expect((await db.query("SELECT 1 FROM meetings WHERE meeting_key = 'm1'"))).toHaveLength(0);
    const { meetings } = await getStatsReport(db, boris.id, range.from, range.to);
    const rows = await getMeetingParticipants(db, boris.id, meetings[0].id);

    expect(rows?.map(r => r.name)).toEqual([ "Борис", "Удалённый пользователь" ]);
  });
});
