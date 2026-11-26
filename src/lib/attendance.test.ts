import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { attendanceCsv, attendanceJournal, attendanceRooms } from "./attendance";
import { type Db, openDb } from "./db";
import { recordMeetingEvent } from "./meetingStats";
import { createUser, type User } from "./users";

let db: Db;
let teacher: User;

const ts = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

async function lesson(meeting: string, room: string, start: string, people: Array<[string, string, string, string?]>) {
  await recordMeetingEvent(db, { type: "joined", meeting, room, ts: ts(start), occupant: { id: `${meeting}-t`, name: "Учитель", user_id: teacher.id } });
  for (const [id, name, from, to] of people) {
    await recordMeetingEvent(db, { type: "joined", meeting, room, ts: ts(from), occupant: { id: `${meeting}-${id}`, name } });
    if (to) {
      await recordMeetingEvent(db, { type: "left", meeting, room, ts: ts(to), occupant: { id: `${meeting}-${id}` } });
    }
  }
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  teacher = (await createUser(db, { email: "t@example.ru", name: "Учитель", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("attendance journal", () => {
  it("builds a participant × meeting table, merges reconnects, exports CSV", async () => {
    await lesson("m1", "klass-5a", "2026-12-01T09:00:00Z", [
      ["a1", "Аня", "2026-12-01T09:00:00Z", "2026-12-01T09:20:00Z"],
      // переподключение той же ученицы
      ["a2", "аня ", "2026-12-01T09:25:00Z", "2026-12-01T09:45:00Z"],
      ["b1", "Боря", "2026-12-01T09:05:00Z", "2026-12-01T09:45:00Z"],
    ]);
    await recordMeetingEvent(db, { type: "ended", meeting: "m1", room: "klass-5a", ts: ts("2026-12-01T09:45:00Z") });
    await lesson("m2", "klass-5a", "2026-12-02T09:00:00Z", [["a3", "Аня", "2026-12-02T09:00:00Z", "2026-12-02T09:30:00Z"]]);
    await recordMeetingEvent(db, { type: "ended", meeting: "m2", room: "klass-5a", ts: ts("2026-12-02T09:45:00Z") });
    await lesson("m3", "planerka", "2026-12-02T12:00:00Z", []);

    const from = new Date("2026-11-30T00:00:00Z");
    const to = new Date("2026-12-03T00:00:00Z");

    expect((await attendanceRooms(db, teacher.id, from, to)).sort()).toEqual(["klass-5a", "planerka"]);
    const journal = await attendanceJournal(db, teacher.id, { room: "klass-5a", from, to }, new Date("2026-12-03T00:00:00Z"));

    expect(journal.meetings).toHaveLength(2);
    const anya = journal.rows.find(r => r.name.startsWith("Аня") || r.name.startsWith("аня"))!;
    const borya = journal.rows.find(r => r.name === "Боря")!;
    const [m1, m2] = journal.meetings.map(m => m.id);

    expect(anya.minutes[m1]).toBe(40);
    expect(anya.minutes[m2]).toBe(30);
    expect(anya.attended).toBe(2);
    expect(borya.minutes[m2]).toBeUndefined();
    expect(borya.attended).toBe(1);

    const csv = attendanceCsv(journal);

    expect(csv.startsWith("﻿Участник;")).toBe(true);
    expect(csv).toContain("Боря;40;н;1;40");

    // чужой организатор ничего не видит
    const other = (await createUser(db, { email: "o@example.ru", name: "Другой", password: "secret123" }))!;

    expect((await attendanceJournal(db, other.id, { from, to })).meetings).toEqual([]);
  });
});
