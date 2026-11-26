import { randomBytes } from "node:crypto";

import { getAccount } from "./billing";
import { companyBackgroundUrl } from "./branding";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { escapeHtml, type Mailer } from "./mailer";
import { createMeetToken, meetingUrl } from "./meet";
import { formatMoscow, parseMoscowDateTime } from "./schedule";
import { normalizeEmail, type User } from "./users";

/**
 * Вебинары (тариф «Бизнес»): комната vebinar-<код> на «зрителях» Jitsi.
 * В основную комнату входят ведущий (владелец вебинара) и спикеры — по JWT с context.chusoft_webinar,
 * зрители открывают ссылку с #config.preferVisitor=true без регистрации и попадают на узлы зрителей.
 * Серверная часть — mod_chusoft_webinar в chusoft-meet (chusoft/deploy/README.md, «Режим вебинара»).
 */
export const WEBINAR_PREFIX = "vebinar-";
/** Платный вебинар: зрителей пускают только с билетом (mod_chusoft_webinar, chusoft_paid_webinar_prefix). */
export const PAID_WEBINAR_PREFIX = "vebinar-p";
export const MAX_TICKET_PRICE_RUB = 100_000;
/** Спикеров, кроме ведущего: основная комната — для выступающих. */
export const MAX_SPEAKERS = 10;
/** Вебинаров у одного владельца (защита от злоупотреблений). */
export const MAX_WEBINARS = 50;

export interface Webinar {
  id: string;
  ownerUserId: string;
  ownerName: string;
  room: string;
  title: string;
  startsAt: Date | null;
  speakers: string[];
  createdAt: Date;
  /** Цена билета, рублей; 0 — бесплатный вебинар */
  priceRub: number;
  /** Сколько билетов можно продать или регистраций принять; null — без ограничения */
  ticketLimit: number | null;
  registrationOpen: boolean;
}

export type WebinarError = "plan_required" | "title" | "starts_at" | "speakers" | "limit" | "not_found" | "price";

export type WebinarRole = "host" | "speaker" | "speaker_unverified" | "viewer";

const ROOM_RE = /^vebinar-(?:[0-9a-f]{12}|p[0-9a-f]{11})$/;

export function isWebinarRoom(room: string): boolean {
  return room.startsWith(WEBINAR_PREFIX);
}

/** Платный вебинар узнаётся по имени комнаты: так его видит и Prosody без запроса к кабинету. */
export function isPaidWebinarRoom(room: string): boolean {
  return room.startsWith(PAID_WEBINAR_PREFIX);
}

/** Ссылка для зрителей: клиент Jitsi сразу просится в зрители. */
export function viewerUrl(config: AppConfig, room: string): string {
  return `${meetingUrl(config, room)}#config.preferVisitor=true`;
}

/** Страница вебинара в кабинете: вход ведущего и спикеров. */
export function webinarPageUrl(config: AppConfig, room: string): string {
  return `${config.appUrl}/webinar/${room}`;
}

/** Email спикеров через запятую, пробел или с новой строки. */
export function parseSpeakers(input: string): { emails: string[] } | { error: "speakers" } {
  const emails = [ ...new Set(input.split(/[\s,;]+/).map(normalizeEmail).filter(Boolean)) ];

  if (emails.length > MAX_SPEAKERS || emails.some(e => e.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) {
    return { error: "speakers" };
  }

  return { emails };
}

interface WebinarRow {
  id: string;
  ownerUserId: string;
  ownerName: string;
  room: string;
  title: string;
  startsAt: Date | null;
  createdAt: Date;
  priceRub: number;
  ticketLimit: number | null;
  registrationOpen: boolean;
}

const SELECT = `SELECT w.id::text AS id, w.owner_user_id::text AS "ownerUserId", u.name AS "ownerName", w.room, w.title,
  w.starts_at AS "startsAt", w.created_at AS "createdAt", w.price_rub AS "priceRub", w.ticket_limit AS "ticketLimit",
  w.registration_open AS "registrationOpen" FROM webinars w JOIN users u ON u.id = w.owner_user_id`;

async function withSpeakers(db: Db, rows: WebinarRow[]): Promise<Webinar[]> {
  if (!rows.length) {
    return [];
  }
  const speakers = await db.query<{ webinarId: string; email: string }>(
    `SELECT webinar_id::text AS "webinarId", email FROM webinar_speakers WHERE webinar_id = ANY($1::bigint[]) ORDER BY email`,
    [rows.map(r => r.id)],
  );

  return rows.map(r => ({ ...r, speakers: speakers.filter(s => s.webinarId === r.id).map(s => s.email) }));
}

export async function getWebinarByRoom(db: Db, room: string): Promise<Webinar | null> {
  if (!ROOM_RE.test(room)) {
    return null;
  }
  const rows = await db.query<WebinarRow>(`${SELECT} WHERE w.room = $1`, [room]);

  return (await withSpeakers(db, rows))[0] ?? null;
}

export async function listWebinars(db: Db, ownerId: string): Promise<Webinar[]> {
  const rows = await db.query<WebinarRow>(
    `${SELECT} WHERE w.owner_user_id = $1 ORDER BY w.starts_at DESC NULLS FIRST, w.created_at DESC`,
    [ownerId],
  );

  return withSpeakers(db, rows);
}

async function sendSpeakerInvite(
  config: AppConfig,
  mailer: Mailer | undefined,
  owner: User,
  webinar: Pick<Webinar, "room" | "title" | "startsAt">,
  email: string,
): Promise<void> {
  if (!mailer || email === normalizeEmail(owner.email)) {
    return;
  }
  const link = webinarPageUrl(config, webinar.room);
  const when = webinar.startsAt ? `Начало: ${formatMoscow(webinar.startsAt)} (МСК).\n` : "";

  try {
    await mailer.send({
      to: email,
      subject: `Вы спикер вебинара «${webinar.title}» — Чусофт встреча`,
      text:
        `Здравствуйте!\n\n${owner.name} добавил вас спикером вебинара «${webinar.title}» в Чусофт встрече.\n${when}\n` +
        `Вход для спикеров: ${link}\n\nВойдите или зарегистрируйтесь с адресом ${email} и подтвердите его — ` +
        `так система узнает вас и пустит в комнату выступающих.\n\n— Чусофт встреча`,
      html:
        `<p>${escapeHtml(owner.name)} добавил вас спикером вебинара «${escapeHtml(webinar.title)}» в Чусофт встрече.</p>` +
        (webinar.startsAt ? `<p>Начало: ${escapeHtml(formatMoscow(webinar.startsAt))} (МСК).</p>` : "") +
        `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#1e5bd8;color:#fff;` +
        'border-radius:8px;text-decoration:none">Вход для спикеров</a></p>' +
        `<p style="color:#5b6475">Войдите или зарегистрируйтесь с адресом ${escapeHtml(email)} и подтвердите его — ` +
        "так система узнает вас и пустит в комнату выступающих.</p>",
    });
  } catch (error) {
    console.error("webinar speaker invite failed", error);
  }
}

export async function createWebinar(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  owner: User,
  input: { title: string; startsAt?: string; speakers?: string; paid?: boolean; priceRub?: string; ticketLimit?: string },
  now = new Date(),
): Promise<{ webinar: Webinar } | { error: WebinarError }> {
  const account = await getAccount(db, config, owner.id, now);

  if (!account.plan.features.webinar) {
    return { error: "plan_required" };
  }
  const title = input.title.trim();

  if (!title || title.length > 120) {
    return { error: "title" };
  }
  let startsAt: Date | null = null;

  if (input.startsAt?.trim()) {
    startsAt = parseMoscowDateTime(input.startsAt.trim());
    if (!startsAt || startsAt.getTime() < now.getTime() - 60 * 60 * 1000) {
      return { error: "starts_at" };
    }
  }
  const speakers = parseSpeakers(input.speakers ?? "");

  if ("error" in speakers) {
    return speakers;
  }
  const priceRub = input.paid ? Number(input.priceRub) : 0;
  const ticketLimit = input.ticketLimit?.trim() ? Number(input.ticketLimit) : null;

  if (input.paid && (!Number.isInteger(priceRub) || priceRub < 1 || priceRub > MAX_TICKET_PRICE_RUB)) {
    return { error: "price" };
  }
  if (ticketLimit !== null && (!Number.isInteger(ticketLimit) || ticketLimit < 1 || ticketLimit > 100_000)) {
    return { error: "price" };
  }
  const [ { count } ] = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM webinars WHERE owner_user_id = $1",
    [owner.id],
  );

  if (Number(count) >= MAX_WEBINARS) {
    return { error: "limit" };
  }
  const room = input.paid
    ? `${PAID_WEBINAR_PREFIX}${randomBytes(6).toString("hex").slice(0, 11)}`
    : `${WEBINAR_PREFIX}${randomBytes(6).toString("hex")}`;
  const [ { id } ] = await db.query<{ id: string }>(
    `INSERT INTO webinars (owner_user_id, room, title, starts_at, created_at, price_rub, ticket_limit)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::text AS id`,
    [owner.id, room, title, startsAt, now, priceRub, ticketLimit],
  );

  for (const email of speakers.emails) {
    await db.query("INSERT INTO webinar_speakers (webinar_id, email) VALUES ($1, $2)", [id, email]);
  }
  for (const email of speakers.emails) {
    await sendSpeakerInvite(config, mailer, owner, { room, title, startsAt }, email);
  }

  return { webinar: (await getWebinarByRoom(db, room))! };
}

async function ownedWebinar(db: Db, owner: User, room: string): Promise<Webinar | null> {
  const webinar = await getWebinarByRoom(db, room);

  return webinar && webinar.ownerUserId === owner.id ? webinar : null;
}

export async function addSpeaker(
  db: Db,
  config: AppConfig,
  mailer: Mailer | undefined,
  owner: User,
  room: string,
  emailInput: string,
): Promise<{ added: true } | { error: WebinarError }> {
  const webinar = await ownedWebinar(db, owner, room);

  if (!webinar) {
    return { error: "not_found" };
  }
  const parsed = parseSpeakers(emailInput);

  if ("error" in parsed || parsed.emails.length !== 1) {
    return { error: "speakers" };
  }
  const [ email ] = parsed.emails;

  if (webinar.speakers.includes(email)) {
    return { added: true };
  }
  if (webinar.speakers.length >= MAX_SPEAKERS) {
    return { error: "speakers" };
  }
  await db.query("INSERT INTO webinar_speakers (webinar_id, email) VALUES ($1, $2)", [webinar.id, email]);
  await sendSpeakerInvite(config, mailer, owner, webinar, email);

  return { added: true };
}

export async function removeSpeaker(db: Db, owner: User, room: string, email: string): Promise<boolean> {
  const webinar = await ownedWebinar(db, owner, room);

  if (!webinar) {
    return false;
  }
  await db.query("DELETE FROM webinar_speakers WHERE webinar_id = $1 AND email = $2", [webinar.id, normalizeEmail(email)]);

  return true;
}

export async function deleteWebinar(db: Db, owner: User, room: string): Promise<boolean> {
  const rows = await db.query("DELETE FROM webinars WHERE room = $1 AND owner_user_id = $2 RETURNING id", [room, owner.id]);

  return rows.length > 0;
}

export function webinarRole(webinar: Webinar, user: User | null): WebinarRole {
  if (!user) {
    return "viewer";
  }
  if (user.id === webinar.ownerUserId) {
    return "host";
  }
  if (webinar.speakers.includes(normalizeEmail(user.email))) {
    // Без подтверждения кто угодно мог бы зарегистрироваться с адресом спикера раньше него.
    return user.emailVerified ? "speaker" : "speaker_unverified";
  }

  return "viewer";
}

export type WebinarJoin =
  | { url: string; role: "host" | "speaker" | "viewer" }
  | { error: "plan_required" | "unverified" };

/**
 * Куда отправить пользователя кабинета: ведущему и спикеру — JWT основной комнаты по тарифу владельца
 * (лимиты комнаты задаёт тариф ведущего, даже если спикер вошёл первым), остальным — ссылка зрителя.
 */
export async function joinWebinar(
  db: Db,
  config: AppConfig,
  webinar: Webinar,
  user: User | null,
  now = new Date(),
): Promise<WebinarJoin> {
  const role = webinarRole(webinar, user);

  if (role === "viewer" || !user) {
    return { url: viewerUrl(config, webinar.room), role: "viewer" };
  }
  if (role === "speaker_unverified") {
    return { error: "unverified" };
  }
  const { plan } = await getAccount(db, config, webinar.ownerUserId, now);

  if (!plan.features.webinar) {
    return { error: "plan_required" };
  }
  const token = await createMeetToken(config, {
    user,
    plan,
    room: webinar.room,
    now,
    moderator: role === "host",
    webinarRole: role,
    companyBackground: await companyBackgroundUrl(db, config, user.id, now),
  });

  return { url: meetingUrl(config, webinar.room, token), role };
}
