import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DevMailer } from "./mailer";
import { recordMeetingEvent } from "./meetingStats";
import { afterMeetingEnded, getMeetingChat, getMeetingSettings, saveMeetingSettings, storeMeetingChat } from "./meetingSummary";
import { createUser, type User } from "./users";

const config = { appUrl: "https://my.chusoft.ru", meetUrl: "https://meet.chusoft.ru" } as AppConfig;
const T0 = Math.floor(new Date("2026-12-01T09:00:00Z").getTime() / 1000);

let db: Db;
let mailer: DevMailer;
let owner: User;

async function meeting(key: string, minutes: number, guests = 1) {
  await recordMeetingEvent(db, { type: "joined", meeting: key, room: "planerka", ts: T0, occupant: { id: `${key}-o`, name: "Анна", user_id: owner.id } });
  for (let i = 0; i < guests; i++) {
    await recordMeetingEvent(db, { type: "joined", meeting: key, room: "planerka", ts: T0 + 60, occupant: { id: `${key}-g${i}`, name: `Гость ${i + 1}` } });
  }
  await recordMeetingEvent(db, { type: "ended", meeting: key, room: "planerka", ts: T0 + minutes * 60 });
}

const CHAT = [
  { ts: T0 + 120, name: "Гость 1", text: "Здравствуйте!" },
  { ts: T0 + 180, name: "Анна", text: "Начинаем" },
];

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  owner = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
});

afterEach(async () => {
  await db.close();
});

describe("meeting summary and chat history", () => {
  it("stores chat only when the owner enabled it, once", async () => {
    expect(await getMeetingSettings(db, owner.id)).toEqual({ saveChat: false, meetingSummary: true });
    await meeting("m1", 30);
    expect(await storeMeetingChat(db, "m1", CHAT)).toBe(0);

    await saveMeetingSettings(db, owner.id, { saveChat: true, meetingSummary: true });
    await meeting("m2", 30);
    expect(await storeMeetingChat(db, "m2", CHAT)).toBe(2);
    expect(await storeMeetingChat(db, "m2", CHAT)).toBe(0);
    const id = (await db.query<{ id: string }>("SELECT id::text AS id FROM meetings WHERE meeting_key = 'm2'"))[0].id;

    expect((await getMeetingChat(db, owner.id, id))!.map(m => m.text)).toEqual(["Здравствуйте!", "Начинаем"]);
    const stranger = (await createUser(db, { email: "x@example.ru", name: "Х", password: "secret123" }))!;

    expect(await getMeetingChat(db, stranger.id, id)).toBeNull();
  });

  it("mails the summary with participants and chat once; skips short or lonely meetings", async () => {
    await saveMeetingSettings(db, owner.id, { saveChat: true, meetingSummary: true });
    await meeting("m1", 45);
    await storeMeetingChat(db, "m1", CHAT);

    expect(await afterMeetingEnded(db, config, mailer, "m1")).toEqual({ mailed: true, crm: 0 });
    expect(await afterMeetingEnded(db, config, mailer, "m1")).toEqual({ mailed: false, crm: 0 });
    expect(mailer.outbox).toHaveLength(1);
    expect(mailer.outbox[0].subject).toBe("Итоги встречи planerka");
    expect(mailer.outbox[0].text).toContain("длилась 45 мин");
    expect(mailer.outbox[0].text).toContain("Гость 1");
    expect(mailer.outbox[0].text).toContain("Гость 1: Здравствуйте!");

    await meeting("short", 1);
    await meeting("alone", 30, 0);
    expect((await afterMeetingEnded(db, config, mailer, "short")).mailed).toBe(false);
    expect((await afterMeetingEnded(db, config, mailer, "alone")).mailed).toBe(false);

    await saveMeetingSettings(db, owner.id, { saveChat: false, meetingSummary: false });
    await meeting("off", 30);
    expect((await afterMeetingEnded(db, config, mailer, "off")).mailed).toBe(false);
    expect(mailer.outbox).toHaveLength(1);
  });
});
