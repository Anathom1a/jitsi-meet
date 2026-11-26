import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { approveKnock, getKnock, handleKnock } from "./lobby";
import { MockMessengerClient } from "./messengers/clients";
import { MockTelegramClient } from "./telegram/client";
import { createUser, type User } from "./users";

const config = {
  appUrl: "https://my.chusoft.ru",
  meetEventsSecret: "s3cret",
  meetLobbyUrl: "http://xmpp.meet.jitsi:5280/chusoft-lobby/approve",
} as AppConfig;
const NOW = new Date("2026-12-01T09:00:00Z");

let db: Db;
let anna: User;
let telegram: MockTelegramClient;
let max: MockMessengerClient;

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  anna = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
  telegram = new MockTelegramClient();
  max = new MockMessengerClient("max");
  await db.query("INSERT INTO personal_rooms (user_id, name) VALUES ($1, 'anna-room')", [anna.id]);
  await db.query("INSERT INTO telegram_links (user_id, chat_id) VALUES ($1, 555)", [anna.id]);
  await db.query("INSERT INTO messenger_links (platform, user_id, chat_key) VALUES ('max', $1, '77')", [anna.id]);
});

afterEach(async () => {
  await db.close();
});

function token(): string {
  return telegram.sent[0].buttons![0][0].url.split("/lobby/")[1];
}

describe("lobby knock notifications", () => {
  it("notifies the room owner in every linked messenger, once per knock", async () => {
    const channels = { telegram, messengers: { max } };
    const event = { room: "anna-room", knock: { id: "kabc123", name: "Иван <b>" } };

    expect(await handleKnock(db, config, channels, event, NOW)).toEqual({ notified: 2 });
    expect(telegram.sent[0].text).toContain("Иван &lt;b&gt; ждёт в зале ожидания");
    expect(telegram.sent[0].buttons![0][0].text).toBe("Пустить");
    expect(max.sent[0]).toMatchObject({ to: "77" });
    expect(await handleKnock(db, config, channels, event, NOW)).toEqual({ notified: 0 });
    expect(await handleKnock(db, config, channels, { room: "nobody-room", knock: { id: "k1", name: "X" } }, NOW)).toBeNull();
  });

  it("admits the guest through Prosody; only the owner can do it", async () => {
    await handleKnock(db, config, { telegram }, { room: "anna-room", knock: { id: "kabc123", name: "Иван" } }, NOW);
    const calls: { url: string; init: RequestInit }[] = [];
    const prosody = (status: number) => (async (url: string, init: RequestInit) => {
      calls.push({ url, init });

      return new Response("{}", { status });
    }) as unknown as typeof fetch;
    const oleg = (await createUser(db, { email: "oleg@example.ru", name: "Олег", password: "secret123" }))!;

    expect(await approveKnock(db, config, oleg.id, token(), prosody(200), NOW)).toBe("forbidden");
    expect(await approveKnock(db, config, anna.id, token(), prosody(500), NOW)).toBe("unavailable");
    expect(await approveKnock(db, config, anna.id, token(), prosody(200), NOW)).toBe("approved");
    expect(calls.at(-1)!.url).toBe("http://xmpp.meet.jitsi:5280/chusoft-lobby/approve");
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ room: "anna-room", knock: "kabc123" });
    expect((calls.at(-1)!.init.headers as Record<string, string>).Authorization).toBe("Bearer s3cret");
    expect(await approveKnock(db, config, anna.id, token(), prosody(200), NOW)).toBe("approved");
    expect(calls).toHaveLength(2);
    // кнопка живёт 30 минут
    expect(await getKnock(db, token(), new Date(NOW.getTime() + 31 * 60_000))).toBeNull();
  });

  it("reports a guest who already left", async () => {
    await handleKnock(db, config, { telegram }, { room: "anna-room", knock: { id: "kgone", name: "Иван" } }, NOW);
    const gone = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;

    expect(await approveKnock(db, config, anna.id, token(), gone, NOW)).toBe("gone");
  });
});
