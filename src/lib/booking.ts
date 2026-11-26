import { randomBytes } from "node:crypto";

import * as z from "zod";

import { getAccount } from "./billing";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { buildCalendar, type IcsEvent } from "./ics";
import { escapeHtml, type Mailer } from "./mailer";
import { generateRoomName, meetingUrl } from "./meet";
import { getRoomAccess } from "./personalRooms";
import { formatMoscow, REMINDER_MIN } from "./schedule";
import { getUserById, hashToken, normalizeEmail, type User } from "./users";

/**
 * Онлайн-запись к специалисту (как Calendly): публичная страница my.chusoft.ru/book/<адрес> со свободными
 * окнами по рабочим часам специалиста. Клиент выбирает время, оставляет имя и email и получает ссылку на
 * встречу с приглашением iCalendar. Запись становится запланированной встречей специалиста (календарь,
 * лента ICS, напоминание), клиенту приходит напоминание за час и ссылка для отмены.
 * Время — московское (UTC+3, без перехода на летнее время).
 */

const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const WEEKDAYS = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"] as const;
/** Сколько активных записей у одного клиента к одному специалисту. */
export const MAX_CLIENT_BOOKINGS = 3;
/** Сколько записей в сутки принимает страница (защита от спама). */
export const MAX_BOOKINGS_PER_DAY = 40;
/** Напоминание клиенту за столько минут. */
export const CLIENT_REMINDER_MIN = 60;

/** Рабочие часы: для каждого дня недели (0 — понедельник) список интервалов «ЧЧ:ММ–ЧЧ:ММ». */
export type WeeklyHours = Array<Array<[string, string]>>;

export interface BookingPage {
  userId: string;
  slug: string;
  title: string;
  description: string;
  durationMin: number;
  bufferMin: number;
  minNoticeMin: number;
  horizonDays: number;
  hours: WeeklyHours;
  enabled: boolean;
}

export interface Booking {
  publicId: string;
  userId: string;
  startsAt: Date;
  durationMin: number;
  clientName: string;
  clientEmail: string;
  comment: string;
  room: string;
  meetingId: string | null;
  canceledAt: Date | null;
}

export const DEFAULT_HOURS: WeeklyHours = [
  [["10:00", "18:00"]],
  [["10:00", "18:00"]],
  [["10:00", "18:00"]],
  [["10:00", "18:00"]],
  [["10:00", "18:00"]],
  [],
  [],
];

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutes(time: string): number {
  const m = TIME_RE.exec(time);

  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const RESERVED_SLUGS = new Set(["cancel", "admin", "api", "new", "edit", "settings", "chusoft"]);

export const BookingPageSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SLUG_RE, { error: "Адрес — от 3 до 40 символов: латиница, цифры и дефис" })
    .refine(s => !RESERVED_SLUGS.has(s) && !s.includes("--"), { error: "Этот адрес недоступен" }),
  title: z.string().trim().min(1, { error: "Укажите название" }).max(100),
  description: z.string().trim().max(1000).default(""),
  durationMin: z.coerce.number().int().min(15).max(240),
  bufferMin: z.coerce.number().int().min(0).max(120),
  minNoticeMin: z.coerce.number().int().min(0).max(14 * 24 * 60),
  horizonDays: z.coerce.number().int().min(1).max(90),
  enabled: z.boolean(),
  hours: z
    .array(z.array(z.tuple([z.string().regex(TIME_RE), z.string().regex(TIME_RE)])).max(4))
    .length(7)
    .refine(days => days.every(day => day.every(([from, to]) => minutes(from) < minutes(to))), {
      error: "Конец рабочего времени должен быть позже начала",
    }),
});

export type BookingPageInput = z.input<typeof BookingPageSchema>;

const PAGE_COLUMNS = `user_id::text AS "userId", slug, title, description, duration_min AS "durationMin",
  buffer_min AS "bufferMin", min_notice_min AS "minNoticeMin", horizon_days AS "horizonDays", hours, enabled`;

const BOOKING_COLUMNS = `b.public_id AS "publicId", b.user_id::text AS "userId", b.starts_at AS "startsAt",
  b.duration_min AS "durationMin", b.client_name AS "clientName", b.client_email AS "clientEmail", b.comment,
  b.room, b.meeting_id::text AS "meetingId", b.canceled_at AS "canceledAt"`;

/** Запись к специалисту есть на тарифах «Про» и «Бизнес». */
async function canTakeBookings(db: Db, config: AppConfig, userId: string, now: Date): Promise<boolean> {
  return (await getAccount(db, config, userId, now)).plan.features.booking;
}

export async function getBookingPage(db: Db, userId: string): Promise<BookingPage | null> {
  const rows = await db.query<BookingPage>(`SELECT ${PAGE_COLUMNS} FROM booking_pages WHERE user_id = $1`, [userId]);

  return rows[0] ?? null;
}

export async function getBookingPageBySlug(db: Db, slug: string): Promise<BookingPage | null> {
  if (!SLUG_RE.test(slug)) {
    return null;
  }
  const rows = await db.query<BookingPage>(`SELECT ${PAGE_COLUMNS} FROM booking_pages WHERE slug = $1`, [slug]);

  return rows[0] ?? null;
}

export type SaveBookingPageResult = { ok: true; page: BookingPage } | { ok: false; field?: string; error: string };

export async function saveBookingPage(
  db: Db,
  config: AppConfig,
  user: User,
  input: BookingPageInput,
  now = new Date(),
): Promise<SaveBookingPageResult> {
  if (!(await canTakeBookings(db, config, user.id, now))) {
    return { ok: false, error: "Онлайн-запись доступна на тарифах «Про» и «Бизнес»." };
  }
  if (!user.emailVerified) {
    return { ok: false, error: "Подтвердите email: от вашего имени клиентам уходят приглашения." };
  }
  const parsed = BookingPageSchema.safeParse(input);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];

    return { ok: false, field: String(issue.path[0] ?? ""), error: issue.message };
  }
  const d = parsed.data;
  const taken = await db.query("SELECT 1 FROM booking_pages WHERE slug = $1 AND user_id <> $2", [d.slug, user.id]);

  if (taken.length) {
    return { ok: false, field: "slug", error: "Этот адрес уже занят" };
  }
  const rows = await db.query<BookingPage>(
    `INSERT INTO booking_pages (user_id, slug, title, description, duration_min, buffer_min, min_notice_min, horizon_days,
       hours, enabled, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (user_id) DO UPDATE SET slug = EXCLUDED.slug, title = EXCLUDED.title, description = EXCLUDED.description,
       duration_min = EXCLUDED.duration_min, buffer_min = EXCLUDED.buffer_min, min_notice_min = EXCLUDED.min_notice_min,
       horizon_days = EXCLUDED.horizon_days, hours = EXCLUDED.hours, enabled = EXCLUDED.enabled, updated_at = EXCLUDED.updated_at
     RETURNING ${PAGE_COLUMNS}`,
    [user.id, d.slug, d.title, d.description, d.durationMin, d.bufferMin, d.minNoticeMin, d.horizonDays,
      JSON.stringify(d.hours), d.enabled, now],
  );

  return { ok: true, page: rows[0] };
}

/** Начало московских суток, в которые попадает момент. */
function moscowDayStart(date: Date): number {
  return Math.floor((date.getTime() + MSK_OFFSET_MS) / DAY_MS) * DAY_MS - MSK_OFFSET_MS;
}

/** День недели по Москве: 0 — понедельник. */
function moscowWeekday(dayStart: number): number {
  return (new Date(dayStart + MSK_OFFSET_MS).getUTCDay() + 6) % 7;
}

/** Занятое время специалиста: его встречи (включая записи) с запасом между ними. */
async function busyIntervals(db: Db, userId: string, from: Date, to: Date): Promise<Array<[number, number]>> {
  const rows = await db.query<{ startsAt: Date; durationMin: number }>(
    `SELECT starts_at AS "startsAt", duration_min AS "durationMin" FROM scheduled_meetings
      WHERE user_id = $1 AND canceled_at IS NULL AND starts_at < $3
        AND starts_at + (duration_min * interval '1 minute') > $2`,
    [userId, from, to],
  );

  return rows.map(r => [r.startsAt.getTime(), r.startsAt.getTime() + r.durationMin * 60_000]);
}

export interface SlotDay {
  /** Начало московских суток */
  date: Date;
  slots: Date[];
}

/** Свободные окна на горизонт записи, по дням. */
export async function availableSlots(db: Db, page: BookingPage, now = new Date()): Promise<SlotDay[]> {
  const first = moscowDayStart(now);
  const until = first + page.horizonDays * DAY_MS;
  const earliest = now.getTime() + page.minNoticeMin * 60_000;
  const duration = page.durationMin * 60_000;
  const buffer = page.bufferMin * 60_000;
  const busy = await busyIntervals(db, page.userId, new Date(first - buffer), new Date(until + buffer));
  const days: SlotDay[] = [];

  for (let day = first; day < until; day += DAY_MS) {
    const slots: Date[] = [];

    for (const [from, to] of page.hours[moscowWeekday(day)] ?? []) {
      const end = day + minutes(to) * 60_000;

      for (let start = day + minutes(from) * 60_000; start + duration <= end; start += duration + buffer) {
        const overlaps = busy.some(([b0, b1]) => start < b1 + buffer && start + duration > b0 - buffer);

        if (start >= earliest && !overlaps) {
          slots.push(new Date(start));
        }
      }
    }
    if (slots.length) {
      days.push({ date: new Date(day), slots });
    }
  }

  return days;
}

export const BookSchema = z.object({
  startsAt: z.string().datetime(),
  name: z.string().trim().min(1, { error: "Укажите имя" }).max(80),
  email: z.email({ error: "Проверьте email" }).max(200),
  comment: z.string().trim().max(1000).default(""),
});

export type BookResult =
  | { ok: true; booking: Booking; cancelToken: string }
  | { ok: false; field?: string; error: string };

function toIcsEvent(config: AppConfig, page: BookingPage, booking: Booking, specialist: User, sequence: number): IcsEvent {
  const url = meetingUrl(config, booking.room);

  return {
    uid: `booking-${booking.publicId}@meet.chusoft.ru`,
    sequence,
    title: `${page.title} — ${specialist.name}`,
    description: `Видеовстреча Чусофт встреча: ${url}`,
    url,
    startsAt: booking.startsAt,
    durationMin: booking.durationMin,
    organizer: { name: specialist.name, email: specialist.email },
    attendees: [booking.clientEmail],
    canceled: booking.canceledAt !== null,
    alarmMin: REMINDER_MIN,
  };
}

function button(url: string, label: string): string {
  return (
    `<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;color:#fff;` +
    `border-radius:8px;text-decoration:none">${escapeHtml(label)}</a></p>`
  );
}

async function sendSafe(mailer: Mailer | undefined, mail: Parameters<Mailer["send"]>[0]): Promise<void> {
  if (!mailer) {
    return;
  }
  try {
    await mailer.send(mail);
  } catch (error) {
    console.error("booking mail failed", mail.to, error);
  }
}

/**
 * Записывает клиента на выбранное окно. Окно проверяется заново: оно должно быть среди свободных
 * прямо сейчас; одновременную запись на одно время не даёт уникальный индекс.
 */
export async function bookSlot(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  page: BookingPage,
  input: z.input<typeof BookSchema>,
  now = new Date(),
): Promise<BookResult> {
  const parsed = BookSchema.safeParse(input);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];

    return { ok: false, field: String(issue.path[0] ?? ""), error: issue.message };
  }
  const specialist = await getUserById(db, page.userId);

  if (!page.enabled || !specialist || !(await canTakeBookings(db, config, page.userId, now))) {
    return { ok: false, error: "Запись сейчас закрыта." };
  }
  const startsAt = new Date(parsed.data.startsAt);
  const email = normalizeEmail(parsed.data.email);
  const free = (await availableSlots(db, page, now)).some(day => day.slots.some(s => s.getTime() === startsAt.getTime()));

  if (!free) {
    return { ok: false, field: "startsAt", error: "Это время уже занято — выберите другое." };
  }
  const counts = await db.query<{ client: string; today: string }>(
    `SELECT count(*) FILTER (WHERE client_email = $2 AND starts_at > $3)::text AS client,
            count(*) FILTER (WHERE created_at > $4)::text AS today
       FROM bookings WHERE user_id = $1 AND canceled_at IS NULL`,
    [page.userId, email, now, new Date(now.getTime() - DAY_MS)],
  );

  if (Number(counts[0].client) >= MAX_CLIENT_BOOKINGS) {
    return { ok: false, error: `У вас уже ${MAX_CLIENT_BOOKINGS} записи к этому специалисту.` };
  }
  if (Number(counts[0].today) >= MAX_BOOKINGS_PER_DAY) {
    return { ok: false, error: "Запись временно недоступна, попробуйте позже." };
  }
  let room = generateRoomName();

  if ((await getRoomAccess(db, room, page.userId)).role === "guest") {
    room = generateRoomName();
  }
  const publicId = randomBytes(9).toString("base64url");
  const cancelToken = randomBytes(24).toString("base64url");
  const inserted = await db.query<Booking>(
    `INSERT INTO bookings AS b (public_id, user_id, starts_at, duration_min, client_name, client_email, comment, room,
       cancel_token_hash, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT DO NOTHING
     RETURNING ${BOOKING_COLUMNS}`,
    [publicId, page.userId, startsAt, page.durationMin, parsed.data.name, email, parsed.data.comment, room,
      hashToken(cancelToken), now],
  );

  if (!inserted[0]) {
    return { ok: false, field: "startsAt", error: "Это время только что заняли — выберите другое." };
  }
  // Запись — это встреча в календаре специалиста: лента ICS, напоминание организатору, занятость.
  const meeting = await db.query<{ id: string }>(
    `INSERT INTO scheduled_meetings (user_id, uid, title, room, starts_at, duration_min, guests, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::text AS id`,
    [page.userId, `booking-${publicId}@meet.chusoft.ru`, `${page.title}: ${parsed.data.name}`, room, startsAt,
      page.durationMin, [email], now],
  );

  await db.query("UPDATE bookings SET meeting_id = $2 WHERE public_id = $1", [publicId, meeting[0].id]);
  const booking = { ...inserted[0], meetingId: meeting[0].id };
  const when = formatMoscow(startsAt);
  const url = meetingUrl(config, room);
  const cancelUrl = `${config.appUrl}/book/cancel/${cancelToken}`;

  await sendSafe(mailer, {
    to: email,
    subject: `Запись подтверждена: ${page.title} — ${when}`,
    text:
      `Здравствуйте, ${parsed.data.name}!\n\nВы записаны: «${page.title}», ${specialist.name}.\n` +
      `Когда: ${when} по Москве, ${page.durationMin} мин.\nСсылка на встречу: ${url}\n\n` +
      `Регистрация не нужна — откройте ссылку в браузере в назначенное время.\n` +
      `Отменить запись: ${cancelUrl}\n\n— Чусофт встреча`,
    html:
      `<p>Здравствуйте, ${escapeHtml(parsed.data.name)}!</p>` +
      `<p>Вы записаны: «${escapeHtml(page.title)}», ${escapeHtml(specialist.name)}.<br>` +
      `Когда: ${escapeHtml(when)} по Москве, ${page.durationMin} мин.</p>` +
      button(url, "Ссылка на встречу") +
      '<p style="color:#5b6475">Регистрация не нужна — откройте ссылку в браузере в назначенное время. ' +
      `Не получается прийти? <a href="${escapeHtml(cancelUrl)}">Отменить запись</a>.</p>`,
    icalEvent: { method: "REQUEST", content: buildCalendar([toIcsEvent(config, page, booking, specialist, 0)], { method: "REQUEST" }) },
  });
  await sendSafe(mailer, {
    to: specialist.email,
    subject: `Новая запись: ${parsed.data.name} — ${when}`,
    text:
      `${parsed.data.name} (${email}) записался(-ась) на «${page.title}».\nКогда: ${when} по Москве, ${page.durationMin} мин.\n` +
      (parsed.data.comment ? `Комментарий: ${parsed.data.comment}\n` : "") +
      `\nВойти во встречу организатором: ${config.appUrl}/meet/${room}\nВсе записи: ${config.appUrl}/account/booking\n\n— Чусофт встреча`,
  });

  return { ok: true, booking, cancelToken };
}

export async function getBookingByCancelToken(db: Db, token: string): Promise<(Booking & { pageTitle: string; specialistName: string }) | null> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) {
    return null;
  }
  const rows = await db.query<Booking & { pageTitle: string; specialistName: string }>(
    `SELECT ${BOOKING_COLUMNS}, p.title AS "pageTitle", u.name AS "specialistName"
       FROM bookings b JOIN booking_pages p ON p.user_id = b.user_id JOIN users u ON u.id = b.user_id
      WHERE b.cancel_token_hash = $1`,
    [hashToken(token)],
  );

  return rows[0] ?? null;
}

async function cancelBooking(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  booking: Booking,
  by: "client" | "specialist",
  now: Date,
): Promise<boolean> {
  const rows = await db.query<Booking>(
    `UPDATE bookings AS b SET canceled_at = $2 WHERE public_id = $1 AND canceled_at IS NULL RETURNING ${BOOKING_COLUMNS}`,
    [booking.publicId, now],
  );
  const canceled = rows[0];

  if (!canceled) {
    return false;
  }
  if (canceled.meetingId) {
    await db.query(
      "UPDATE scheduled_meetings SET canceled_at = $2, sequence = sequence + 1 WHERE id = $1 AND canceled_at IS NULL",
      [canceled.meetingId, now],
    );
  }
  const [page, specialist] = await Promise.all([getBookingPage(db, canceled.userId), getUserById(db, canceled.userId)]);

  if (!page || !specialist) {
    return true;
  }
  const when = formatMoscow(canceled.startsAt);

  await sendSafe(mailer, {
    to: canceled.clientEmail,
    subject: `Запись отменена: ${page.title} — ${when}`,
    text:
      by === "client"
        ? `Вы отменили запись «${page.title}» на ${when} по Москве.\n\nЗаписаться снова: ${config.appUrl}/book/${page.slug}\n\n— Чусофт встреча`
        : `${specialist.name} отменил(а) вашу запись «${page.title}» на ${when} по Москве.\n\n` +
          `Выбрать другое время: ${config.appUrl}/book/${page.slug}\n\n— Чусофт встреча`,
    icalEvent: { method: "CANCEL", content: buildCalendar([toIcsEvent(config, page, canceled, specialist, 1)], { method: "CANCEL" }), filename: "cancel.ics" },
  });
  if (by === "client") {
    await sendSafe(mailer, {
      to: specialist.email,
      subject: `Запись отменена: ${canceled.clientName} — ${when}`,
      text: `${canceled.clientName} (${canceled.clientEmail}) отменил(а) запись «${page.title}» на ${when} по Москве. Время снова свободно.\n\n— Чусофт встреча`,
    });
  }

  return true;
}

export async function cancelBookingByClient(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  token: string,
  now = new Date(),
): Promise<boolean> {
  const booking = await getBookingByCancelToken(db, token);

  return booking ? cancelBooking(db, config, mailer, booking, "client", now) : false;
}

export async function cancelBookingBySpecialist(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  specialist: User,
  publicId: string,
  now = new Date(),
): Promise<boolean> {
  const rows = await db.query<Booking>(`SELECT ${BOOKING_COLUMNS} FROM bookings b WHERE b.public_id = $1 AND b.user_id = $2`, [
    publicId,
    specialist.id,
  ]);

  return rows[0] ? cancelBooking(db, config, mailer, rows[0], "specialist", now) : false;
}

export async function listBookings(db: Db, userId: string, now = new Date()): Promise<Booking[]> {
  return db.query<Booking>(
    `SELECT ${BOOKING_COLUMNS} FROM bookings b
      WHERE b.user_id = $1 AND b.canceled_at IS NULL AND b.starts_at + (b.duration_min * interval '1 minute') > $2
      ORDER BY b.starts_at LIMIT 200`,
    [userId, now],
  );
}

/** Напоминания клиентам за CLIENT_REMINDER_MIN минут (cron). Каждой записи — одно. */
export async function sendClientReminders(db: Db, config: AppConfig, mailer: Mailer | undefined, now = new Date()): Promise<number> {
  if (!mailer) {
    return 0;
  }
  const due = await db.query<Booking & { pageTitle: string; specialistName: string }>(
    `SELECT ${BOOKING_COLUMNS}, p.title AS "pageTitle", u.name AS "specialistName"
       FROM bookings b JOIN booking_pages p ON p.user_id = b.user_id JOIN users u ON u.id = b.user_id
      WHERE b.canceled_at IS NULL AND b.reminder_sent_at IS NULL AND b.starts_at > $1 AND b.starts_at <= $2`,
    [now, new Date(now.getTime() + CLIENT_REMINDER_MIN * 60_000)],
  );
  let sent = 0;

  for (const b of due) {
    const claimed = await db.query(
      "UPDATE bookings SET reminder_sent_at = $2 WHERE public_id = $1 AND reminder_sent_at IS NULL RETURNING 1",
      [b.publicId, now],
    );

    if (!claimed.length) {
      continue;
    }
    const minutesLeft = Math.max(1, Math.round((b.startsAt.getTime() - now.getTime()) / 60_000));
    const url = meetingUrl(config, b.room);

    await sendSafe(mailer, {
      to: b.clientEmail,
      subject: `Через ${minutesLeft} мин: ${b.pageTitle}`,
      text: `Здравствуйте, ${b.clientName}!\n\nЧерез ${minutesLeft} мин начнётся встреча «${b.pageTitle}» (${b.specialistName}).\nСсылка: ${url}\n\n— Чусофт встреча`,
      html:
        `<p>Здравствуйте, ${escapeHtml(b.clientName)}!</p>` +
        `<p>Через ${minutesLeft} мин начнётся встреча «${escapeHtml(b.pageTitle)}» (${escapeHtml(b.specialistName)}).</p>` +
        button(url, "Войти во встречу"),
    });
    sent++;
  }

  return sent;
}

/** «Пн, 1 декабря» для заголовка дня. */
export function formatDay(date: Date): string {
  return date.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", weekday: "short", day: "numeric", month: "long" });
}

export function formatTime(date: Date): string {
  return date.toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit" });
}
