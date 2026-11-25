import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteAccount } from "./accountDeletion";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { buildCalendar, foldLine, icsDate, icsText } from "./ics";
import { DevMailer } from "./mailer";
import { saveRoom } from "./personalRooms";
import {
  cancelScheduledMeeting,
  feedByToken,
  googleCalendarUrl,
  listUpcoming,
  MAX_GUESTS,
  meetingIcs,
  parseMoscowDateTime,
  rotateFeedToken,
  scheduleMeeting,
  sendReminders,
} from "./schedule";
import { MockTelegramClient } from "./telegram/client";
import { consumeLinkToken, createLinkToken } from "./telegram/linking";
import { createUser, markEmailVerified, type User } from "./users";

const config = { appUrl: "https://my.chusoft.ru", meetUrl: "https://meet.chusoft.ru" } as AppConfig;
const NOW = new Date("2026-11-25T07:00:00Z"); // 10:00 МСК

let db: Db;
let mailer: DevMailer;
let user: User;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  user = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
  await markEmailVerified(db, user.id);
  user = { ...user, emailVerified: true };
});

afterEach(async () => {
  await db.close();
});

function plan(extra: Partial<Parameters<typeof scheduleMeeting>[4]> = {}) {
  return scheduleMeeting(db, config, mailer, user, {
    title: "Планёрка",
    startsAt: "2026-11-26T11:30",
    durationMin: 60,
    guests: "",
    ...extra,
  }, NOW);
}

describe("iCalendar", () => {
  it("formats dates in UTC and escapes text", () => {
    expect(icsDate(new Date("2026-11-26T08:30:00Z"))).toBe("20261126T083000Z");
    expect(icsText("a;b,c\\d\nновая строка")).toBe("a\\;b\\,c\\\\d\\nновая строка");
  });

  it("folds long lines at 75 octets without breaking Cyrillic", () => {
    const line = `SUMMARY:${"Ж".repeat(60)}`;
    const folded = foldLine(line);
    const parts = folded.split("\r\n ");

    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    }
    expect(parts.join("")).toBe(line);
  });

  it("builds a calendar with alarm, organizer and attendees", () => {
    const ics = buildCalendar([{
      uid: "u1@meet.chusoft.ru", sequence: 0, title: "Встреча", description: "Ссылка", url: "https://meet.chusoft.ru/x",
      startsAt: new Date("2026-11-26T08:30:00Z"), durationMin: 45, organizer: { name: 'Анна "А"', email: "anna@example.ru" },
      attendees: [ "oleg@example.ru" ], canceled: false, alarmMin: 15,
    }], { method: "REQUEST", now: NOW }).replace(/\r\n /g, ""); // разворачиваем перенесённые строки

    expect(ics).toContain("METHOD:REQUEST\r\n");
    expect(ics).toContain("DTSTART:20261126T083000Z\r\nDTEND:20261126T091500Z");
    expect(ics).toContain("ORGANIZER;CN=\"Анна 'А'\":mailto:anna@example.ru");
    expect(ics).toContain("ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:oleg@example.ru");
    expect(ics).toContain("TRIGGER:-PT15M");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});

describe("scheduled meetings", () => {
  it("parses Moscow local time (UTC+3)", () => {
    expect(parseMoscowDateTime("2026-11-26T11:30")?.toISOString()).toBe("2026-11-26T08:30:00.000Z");
    expect(parseMoscowDateTime("завтра")).toBeNull();
  });

  it("schedules a meeting and invites guests with an iCalendar REQUEST", async () => {
    const result = await plan({ guests: "Oleg@example.ru; maria@example.ru, oleg@example.ru" });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.invited).toBe(2);
    expect(result.meeting.guests).toEqual([ "oleg@example.ru", "maria@example.ru" ]);
    expect(result.meeting.startsAt.toISOString()).toBe("2026-11-26T08:30:00.000Z");

    const invite = mailer.outbox.find(m => m.to === "oleg@example.ru")!;

    expect(invite.subject).toContain("Приглашение: Планёрка");
    expect(invite.icalEvent?.method).toBe("REQUEST");
    expect(invite.icalEvent?.content).toContain(`UID:${result.meeting.uid}`);
    expect(invite.text).toContain(`https://meet.chusoft.ru/${result.meeting.room}`);
  });

  it("validates input and protects against spam", async () => {
    expect(await plan({ startsAt: "2026-11-24T10:00" })).toMatchObject({ ok: false, field: "startsAt" });
    expect(await plan({ title: "  " })).toMatchObject({ ok: false, field: "title" });
    expect(await plan({ guests: "not-an-email" })).toMatchObject({ ok: false, field: "guests" });
    const many = Array.from({ length: MAX_GUESTS + 1 }, (_, i) => `g${i}@example.ru`).join(",");

    expect(await plan({ guests: many })).toMatchObject({ ok: false, field: "guests" });

    user = { ...user, emailVerified: false };
    expect(await plan({ guests: "oleg@example.ru" })).toMatchObject({ ok: false, field: "guests" });
    expect((await plan()).ok).toBe(true); // без приглашений подтверждение не нужно
  });

  it("uses the personal room when asked", async () => {
    expect(await plan({ usePersonalRoom: true })).toMatchObject({ ok: false, field: "usePersonalRoom" });
    await saveRoom(db, user.id, { name: "anna", lobby: true, password: null });
    expect(await plan({ usePersonalRoom: true })).toMatchObject({ ok: true, meeting: { room: "anna" } });
  });

  it("cancels with an iCalendar CANCEL and a higher SEQUENCE", async () => {
    const result = await plan({ guests: "oleg@example.ru" });

    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(await cancelScheduledMeeting(db, config, mailer, user, result.meeting.id, NOW)).toBe(true);
    expect(await cancelScheduledMeeting(db, config, mailer, user, result.meeting.id, NOW)).toBe(false);

    const cancel = mailer.outbox[0];

    expect(cancel.subject).toBe("Отменена: Планёрка");
    expect(cancel.icalEvent?.method).toBe("CANCEL");
    expect(cancel.icalEvent?.content).toContain("SEQUENCE:1");
    expect(cancel.icalEvent?.content).toContain("STATUS:CANCELLED");
    expect(await listUpcoming(db, user.id, NOW)).toHaveLength(0);
  });

  it("other users cannot cancel", async () => {
    const other = (await createUser(db, { email: "b@example.ru", name: "Б", password: "secret123" }))!;
    const result = await plan();

    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(await cancelScheduledMeeting(db, config, mailer, other, result.meeting.id, NOW)).toBe(false);
  });

  it("single .ics and Google link", async () => {
    const result = await plan();

    if (!result.ok) {
      throw new Error(result.error);
    }
    expect(meetingIcs(config, result.meeting, user)).toContain("METHOD:PUBLISH");
    const google = new URL(googleCalendarUrl(config, result.meeting));

    expect(google.searchParams.get("dates")).toBe("20261126T083000Z/20261126T093000Z");
    expect(google.searchParams.get("text")).toBe("Планёрка");
  });
});

describe("calendar feed", () => {
  it("serves the feed by secret token; rotating invalidates the old link", async () => {
    await plan();
    const token = await rotateFeedToken(db, user.id);
    const feed = await feedByToken(db, config, token, NOW);

    expect(feed).toContain("X-WR-CALNAME:Чусофт встреча");
    expect(feed).toContain("SUMMARY:Планёрка");
    expect(feed).not.toContain("ATTENDEE");

    const next = await rotateFeedToken(db, user.id);

    expect(await feedByToken(db, config, token, NOW)).toBeNull();
    expect(await feedByToken(db, config, next, NOW)).not.toBeNull();
    expect(await feedByToken(db, config, "short", NOW)).toBeNull();
  });
});

describe("reminders", () => {
  it(`reminds by email ${15} minutes before, once`, async () => {
    const result = await plan();

    if (!result.ok) {
      throw new Error(result.error);
    }
    const start = result.meeting.startsAt.getTime();

    expect(await sendReminders(db, config, { mailer }, new Date(start - 20 * 60_000))).toBe(0);
    expect(await sendReminders(db, config, { mailer }, new Date(start - 10 * 60_000))).toBe(1);
    expect(mailer.outbox[0].subject).toBe("Через 10 мин: Планёрка");
    expect(await sendReminders(db, config, { mailer }, new Date(start - 5 * 60_000))).toBe(0);
  });

  it("prefers Telegram when linked and skips canceled meetings", async () => {
    const telegram = new MockTelegramClient();

    await consumeLinkToken(db, await createLinkToken(db, user.id), { chatId: 777 });
    const a = await plan();
    const b = await plan({ startsAt: "2026-11-26T11:35" });

    if (!a.ok || !b.ok) {
      throw new Error("plan failed");
    }
    await cancelScheduledMeeting(db, config, mailer, user, b.meeting.id, NOW);
    mailer.outbox.length = 0;
    expect(await sendReminders(db, config, { mailer, telegram }, new Date(a.meeting.startsAt.getTime() - 10 * 60_000))).toBe(1);
    expect(telegram.sent[0]).toMatchObject({ chatId: 777 });
    expect(telegram.sent[0].text).toContain("Планёрка");
    expect(mailer.outbox).toHaveLength(0);
  });

  it("account deletion removes scheduled meetings and the feed", async () => {
    await plan();
    const token = await rotateFeedToken(db, user.id);

    await deleteAccount(db, undefined, config, user, "secret123");
    expect(await listUpcoming(db, user.id, NOW)).toHaveLength(0);
    expect(await feedByToken(db, config, token, NOW)).toBeNull();
  });
});
