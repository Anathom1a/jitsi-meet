import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  acceptCall,
  CALL_WAIT_MIN,
  cancelCall,
  listCalls,
  MAX_WAITING_PER_IP,
  normalizeOrigin,
  saveCallWidget,
  startCall,
  visitorStatus,
  widgetScript,
} from "./callWidget";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { MockTelegramClient } from "./telegram/client";
import { DAY_MS } from "./subscription";
import { createUser, type User } from "./users";

const config = { appUrl: "https://my.chusoft.ru", meetUrl: "https://meet.chusoft.ru", graceDays: 3 } as AppConfig;
const NOW = new Date("2026-12-01T09:00:00Z");
const at = (sec: number) => new Date(NOW.getTime() + sec * 1000);

let db: Db;
let boss: User;
let anna: User;
let telegram: MockTelegramClient;

async function subscribe(userId: string, planId: string) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)
     ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id`,
    [userId, planId, new Date(Date.now() + 30 * DAY_MS)],
  );
}

async function widget() {
  const saved = await saveCallWidget(db, config, boss.id, { title: "Позвонить нам", origins: "romashka.ru, https://shop.romashka.ru/", enabled: true }, NOW);

  if (!saved.ok) {
    throw new Error(saved.error);
  }

  return saved.widget;
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  boss = (await createUser(db, { email: "boss@example.ru", name: "Босс", password: "secret123" }))!;
  anna = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
  telegram = new MockTelegramClient();
  await subscribe(boss.id, "business");
  await db.query("INSERT INTO teams (owner_user_id, name) VALUES ($1, 'Ромашка')", [boss.id]);
  await db.query(
    "INSERT INTO team_members (team_id, user_id, role) SELECT id, $1::bigint, 'owner' FROM teams UNION ALL SELECT id, $2::bigint, 'member' FROM teams",
    [boss.id, anna.id],
  );
  await db.query("INSERT INTO telegram_links (user_id, chat_id) VALUES ($1, 1), ($2, 2)", [boss.id, anna.id]);
});

afterEach(async () => {
  await db.close();
});

describe("call widget", () => {
  it("is configured by a Business owner for listed sites", async () => {
    expect(normalizeOrigin("romashka.ru/contacts")).toBe("https://romashka.ru");
    expect(normalizeOrigin("localhost")).toBeNull();
    expect(await saveCallWidget(db, config, anna.id, { title: "", origins: "a.ru", enabled: true }, NOW)).toMatchObject({ ok: false });
    const w = await widget();

    expect(w.allowedOrigins).toEqual(["https://romashka.ru", "https://shop.romashka.ru"]);
    const script = widgetScript(config, w);

    expect(script).toContain(`https://my.chusoft.ru/call/${w.publicId}`);
    expect(script).toContain('["https://romashka.ru","https://shop.romashka.ru"]');
  });

  it("queues a visitor, notifies operators, first operator wins, visitor gets the meeting", async () => {
    const w = await widget();
    const call = await startCall(db, config, { telegram }, w, { name: "Пётр", contact: "+7 900", pageUrl: "https://romashka.ru/tarify", ip: "1.1.1.1" }, NOW);

    if (!call.ok) {
      throw new Error(call.error);
    }
    expect(telegram.sent.map(m => m.chatId).sort()).toEqual([1, 2]);
    expect(telegram.sent[0].text).toContain("Пётр");
    expect(await visitorStatus(db, config, call.visitorToken, at(5))).toEqual({ status: "waiting", position: 1 });

    const queue = await listCalls(db, anna.id, at(6));

    expect(queue.waiting).toHaveLength(1);
    expect(queue.waiting[0]).toMatchObject({ name: "Пётр", pageUrl: "https://romashka.ru/tarify" });
    const room = await acceptCall(db, config, anna.id, queue.waiting[0].publicId, at(7));

    expect(room).toBeTruthy();
    expect(await acceptCall(db, config, boss.id, queue.waiting[0].publicId, at(8))).toBeNull();
    expect(await visitorStatus(db, config, call.visitorToken, at(9))).toEqual({
      status: "accepted",
      position: 0,
      url: `https://meet.chusoft.ru/${room}`,
    });
    // запись встречи — оператору
    expect(await db.query("SELECT 1 FROM organizer_rooms WHERE room = $1 AND user_id = $2", [room, anna.id])).toHaveLength(1);
    expect((await listCalls(db, boss.id, at(10))).recent[0]).toMatchObject({ status: "accepted", operatorName: "Анна" });
  });

  it("misses unanswered calls, drops gone visitors, limits per IP and cancels", async () => {
    const w = await widget();
    const first = await startCall(db, config, { telegram }, w, { name: "А", contact: "", pageUrl: "https://evil.example/x", ip: "2.2.2.2" }, NOW);

    if (!first.ok) {
      throw new Error(first.error);
    }
    // чужой адрес страницы не сохраняется
    expect((await listCalls(db, boss.id, NOW)).waiting[0].pageUrl).toBe("");

    for (let i = 1; i < MAX_WAITING_PER_IP; i++) {
      await startCall(db, config, { telegram }, w, { name: `Б${i}`, contact: "", pageUrl: "", ip: "2.2.2.2" }, NOW);
    }
    expect(await startCall(db, config, { telegram }, w, { name: "Лишний", contact: "", pageUrl: "", ip: "2.2.2.2" }, NOW))
      .toMatchObject({ ok: false });

    // посетитель опрашивает статус, но никто не отвечает
    for (let s = 20; s <= CALL_WAIT_MIN * 60; s += 20) {
      await visitorStatus(db, config, first.visitorToken, at(s));
    }
    expect(await visitorStatus(db, config, first.visitorToken, at(CALL_WAIT_MIN * 60 + 10))).toEqual({ status: "missed", position: 0 });
    // остальные перестали опрашивать — ушли
    expect((await listCalls(db, boss.id, at(CALL_WAIT_MIN * 60 + 10))).waiting).toHaveLength(0);

    const later = await startCall(db, config, { telegram }, w, { name: "В", contact: "", pageUrl: "", ip: "3.3.3.3" }, at(400));

    if (!later.ok) {
      throw new Error(later.error);
    }
    await cancelCall(db, later.visitorToken);
    expect(await visitorStatus(db, config, later.visitorToken, at(401))).toEqual({ status: "canceled", position: 0 });
  });
});
