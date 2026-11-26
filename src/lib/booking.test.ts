import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  availableSlots,
  type BookingPageInput,
  bookSlot,
  cancelBookingByClient,
  cancelBookingBySpecialist,
  DEFAULT_HOURS,
  getBookingPage,
  listBookings,
  MAX_CLIENT_BOOKINGS,
  saveBookingPage,
  sendClientReminders,
} from "./booking";
import type { AppConfig } from "./config";
import { type Db, openDb } from "./db";
import { DevMailer } from "./mailer";
import { listUpcoming } from "./schedule";
import { DAY_MS } from "./subscription";
import { createUser, markEmailVerified, type User } from "./users";

const config = {
  appUrl: "https://my.chusoft.ru",
  meetUrl: "https://meet.chusoft.ru",
  meetDomain: "meet.chusoft.ru",
  graceDays: 3,
} as AppConfig;
// Понедельник, 30 ноября 2026, 09:00 по Москве
const NOW = new Date("2026-11-30T06:00:00Z");

let db: Db;
let mailer: DevMailer;
let anna: User;

const SETTINGS: BookingPageInput = {
  slug: "anna-psy",
  title: "Консультация психолога",
  description: "",
  durationMin: 50,
  bufferMin: 10,
  minNoticeMin: 120,
  horizonDays: 7,
  enabled: true,
  hours: DEFAULT_HOURS,
};

async function subscribe(userId: string, planId: string) {
  await db.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_end, auto_renew) VALUES ($1, $2, 'active', $3, true)
     ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id`,
    [userId, planId, new Date(Date.now() + 30 * DAY_MS)],
  );
}

async function page() {
  const result = await saveBookingPage(db, config, anna, SETTINGS, NOW);

  expect(result.ok).toBe(true);

  return (await getBookingPage(db, anna.id))!;
}

const book = async (startsAt: string, email = "client@example.ru") =>
  bookSlot(db, config, mailer, await page(), { startsAt, name: "Клиент", email, comment: "Тревожность" }, NOW);

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://" });
  mailer = new DevMailer();
  anna = (await createUser(db, { email: "anna@example.ru", name: "Анна", password: "secret123" }))!;
  await markEmailVerified(db, anna.id, NOW);
  anna = { ...anna, emailVerified: true };
});

afterEach(async () => {
  await db.close();
});

describe("online booking", () => {
  it("is available on paid plans with a verified email; slug is validated", async () => {
    expect(await saveBookingPage(db, config, anna, SETTINGS, NOW)).toMatchObject({ ok: false });
    await subscribe(anna.id, "pro");
    expect(await saveBookingPage(db, config, { ...anna, emailVerified: false }, SETTINGS, NOW)).toMatchObject({ ok: false });
    expect(await saveBookingPage(db, config, anna, { ...SETTINGS, slug: "Плохой адрес" }, NOW)).toMatchObject({ field: "slug" });
    expect(await saveBookingPage(db, config, anna, { ...SETTINGS, slug: "cancel" }, NOW)).toMatchObject({ field: "slug" });
    expect(
      await saveBookingPage(db, config, anna, { ...SETTINGS, hours: [[["18:00", "10:00"]], [], [], [], [], [], []] }, NOW),
    ).toMatchObject({ field: "hours" });
    expect((await saveBookingPage(db, config, anna, SETTINGS, NOW)).ok).toBe(true);

    const oleg = (await createUser(db, { email: "oleg@example.ru", name: "Олег", password: "secret123" }))!;

    await subscribe(oleg.id, "pro");
    expect(await saveBookingPage(db, config, { ...oleg, emailVerified: true }, SETTINGS, NOW)).toMatchObject({
      field: "slug",
      error: "Этот адрес уже занят",
    });
  });

  it("offers slots by working hours, notice, buffer and busy meetings", async () => {
    await subscribe(anna.id, "pro");
    const days = await availableSlots(db, await page(), NOW);
    const time = (d: Date) => d.toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit" });

    // Пн: с 10:00 по 50 мин + 10 мин перерыва, но не раньше 11:00 (за 2 часа)
    expect(days[0].slots.map(time)).toEqual(["11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00"]);
    // 7 дней, из них Сб и Вс — выходные
    expect(days).toHaveLength(5);

    await db.query(
      `INSERT INTO scheduled_meetings (user_id, uid, title, room, starts_at, duration_min) VALUES ($1, 'x', 'Планёрка', 'r', $2, 35)`,
      [anna.id, new Date("2026-11-30T10:20:00Z")],
    );
    // встреча 13:20–13:55 занимает окно 13:00, а с перерывом 10 мин — и 14:00
    expect((await availableSlots(db, await page(), NOW))[0].slots.map(time)).toEqual(["11:00", "12:00", "15:00", "16:00", "17:00"]);
  });

  it("books a slot: meeting in the calendar, emails with ICS, no double booking", async () => {
    await subscribe(anna.id, "pro");
    const result = await book("2026-11-30T08:00:00.000Z");

    expect(result.ok).toBe(true);
    const upcoming = await listUpcoming(db, anna.id, NOW);

    expect(upcoming).toHaveLength(1);
    expect(upcoming[0]).toMatchObject({ title: "Консультация психолога: Клиент", durationMin: 50, guests: ["client@example.ru"] });

    const toClient = mailer.outbox.find(m => m.to === "client@example.ru")!;

    expect(toClient.subject).toContain("Запись подтверждена");
    expect(toClient.text).toContain("https://meet.chusoft.ru/");
    expect(toClient.text).toMatch(/https:\/\/my\.chusoft\.ru\/book\/cancel\/[A-Za-z0-9_-]{32}/);
    expect(toClient.icalEvent?.method).toBe("REQUEST");
    expect(mailer.outbox.find(m => m.to === "anna@example.ru")!.text).toContain("Тревожность");

    expect(await book("2026-11-30T08:00:00.000Z", "other@example.ru")).toMatchObject({ ok: false, field: "startsAt" });
    // время вне рабочих часов
    expect(await book("2026-11-30T05:00:00.000Z")).toMatchObject({ ok: false, field: "startsAt" });
    expect(await book("2026-11-30T09:00:00.000Z", "bad")).toMatchObject({ ok: false, field: "email" });
  });

  it("limits active bookings per client", async () => {
    await subscribe(anna.id, "pro");
    const slots = (await availableSlots(db, await page(), NOW)).flatMap(d => d.slots);

    for (let i = 0; i < MAX_CLIENT_BOOKINGS; i++) {
      expect((await book(slots[i].toISOString())).ok).toBe(true);
    }
    expect(await book(slots[MAX_CLIENT_BOOKINGS].toISOString())).toMatchObject({ ok: false });
  });

  it("client and specialist can cancel; the slot becomes free again", async () => {
    await subscribe(anna.id, "pro");
    const first = await book("2026-11-30T08:00:00.000Z");

    if (!first.ok) {
      throw new Error(first.error);
    }
    expect(await cancelBookingByClient(db, config, mailer, "bad-token", NOW)).toBe(false);
    expect(await cancelBookingByClient(db, config, mailer, first.cancelToken, NOW)).toBe(true);
    expect(await cancelBookingByClient(db, config, mailer, first.cancelToken, NOW)).toBe(false);
    expect(await listUpcoming(db, anna.id, NOW)).toEqual([]);
    expect(mailer.outbox[0]).toMatchObject({ to: "anna@example.ru" });
    expect(mailer.outbox[0].subject).toContain("Запись отменена");

    const second = await book("2026-11-30T08:00:00.000Z");

    expect(second.ok).toBe(true);
    const [booking] = await listBookings(db, anna.id, NOW);

    expect(await cancelBookingBySpecialist(db, config, mailer, anna, booking.publicId, NOW)).toBe(true);
    expect(mailer.outbox[0]).toMatchObject({ to: "client@example.ru" });
    expect(mailer.outbox[0].icalEvent?.method).toBe("CANCEL");
  });

  it("reminds the client an hour before, once", async () => {
    await subscribe(anna.id, "pro");
    await book("2026-11-30T08:00:00.000Z");
    const soon = new Date("2026-11-30T07:10:00Z");

    expect(await sendClientReminders(db, config, mailer, NOW)).toBe(0);
    expect(await sendClientReminders(db, config, mailer, soon)).toBe(1);
    expect(mailer.outbox[0].subject).toBe("Через 50 мин: Консультация психолога");
    expect(await sendClientReminders(db, config, mailer, soon)).toBe(0);
  });
});
