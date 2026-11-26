import { randomBytes } from "node:crypto";

import { getAccount } from "./billing";
import { recordBrandedRoom, recordOrganizerRoom } from "./branding";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { EMBED_PLANS } from "./embed";
import { generateRoomName, meetingUrl } from "./meet";
import { type NotifyChannels, notifyUser } from "./notifyUser";
import { hashToken } from "./users";

/**
 * Кнопка «Позвонить нам» для сайта клиента (тариф «Бизнес»): видеоподдержка и видеопродажи.
 *
 * Скрипт /widget/call.js?w=<id> добавляет на сайт кнопку, она открывает окно my.chusoft.ru/call/<id>. Посетитель
 * называет себя и встаёт в очередь, операторы (владелец тарифа и участники его команды) получают уведомление в
 * мессенджер и видят очередь в кабинете (/account/calls). Кто первым нажал «Принять», входит во встречу
 * организатором, окно посетителя само открывает ту же встречу. Без ответа за CALL_WAIT_MIN минут звонок
 * считается пропущенным и остаётся в списке «Пропущенные» с контактами посетителя.
 */

export const CALL_WAIT_MIN = 5;
/** Посетитель считается ушедшим, если его окно не опрашивало статус столько секунд. */
export const VISITOR_GONE_SEC = 30;
export const MAX_WAITING_PER_WIDGET = 20;
export const MAX_WAITING_PER_IP = 3;

export interface CallWidget {
  ownerUserId: string;
  publicId: string;
  title: string;
  allowedOrigins: string[];
  enabled: boolean;
}

export type CallStatus = "waiting" | "accepted" | "missed" | "canceled";

export interface CallRequest {
  publicId: string;
  ownerUserId: string;
  name: string;
  contact: string;
  pageUrl: string;
  room: string;
  status: CallStatus;
  operatorName: string | null;
  createdAt: Date;
}

const WIDGET_COLUMNS = `owner_user_id::text AS "ownerUserId", public_id AS "publicId", title, allowed_origins AS "allowedOrigins", enabled`;
const CALL_COLUMNS = `c.public_id AS "publicId", c.owner_user_id::text AS "ownerUserId", c.name, c.contact, c.page_url AS "pageUrl",
  c.room, c.status, u.name AS "operatorName", c.created_at AS "createdAt"`;

/** «https://romashka.ru/», «romashka.ru» → https://romashka.ru. */
export function normalizeOrigin(input: string): string | null {
  const value = input.trim();

  try {
    const url = new URL(/^https?:\/\//.test(value) ? value : `https://${value}`);

    return url.hostname.includes(".") ? url.origin : null;
  } catch {
    return null;
  }
}

export async function getCallWidget(db: Db, ownerUserId: string): Promise<CallWidget | null> {
  const rows = await db.query<CallWidget>(`SELECT ${WIDGET_COLUMNS} FROM call_widgets WHERE owner_user_id = $1`, [ownerUserId]);

  return rows[0] ?? null;
}

export async function getCallWidgetByPublicId(db: Db, publicId: string): Promise<CallWidget | null> {
  if (!/^[0-9a-f]{16}$/.test(publicId)) {
    return null;
  }
  const rows = await db.query<CallWidget>(`SELECT ${WIDGET_COLUMNS} FROM call_widgets WHERE public_id = $1`, [publicId]);

  return rows[0] ?? null;
}

async function widgetAllowed(db: Db, config: AppConfig, ownerUserId: string, now: Date): Promise<boolean> {
  const account = await getAccount(db, config, ownerUserId, now);

  return !account.viaTeam && EMBED_PLANS.includes(account.planId);
}

export async function saveCallWidget(
  db: Db,
  config: AppConfig,
  ownerUserId: string,
  input: { title: string; origins: string; enabled: boolean },
  now = new Date(),
): Promise<{ ok: true; widget: CallWidget } | { ok: false; error: string }> {
  if (!(await widgetAllowed(db, config, ownerUserId, now))) {
    return { ok: false, error: "Кнопка «Позвонить нам» доступна владельцу тарифа «Бизнес»." };
  }
  const title = input.title.trim().slice(0, 40) || "Позвонить нам";
  const origins: string[] = [];

  for (const part of input.origins.split(/[\s,;]+/).filter(Boolean)) {
    const origin = normalizeOrigin(part);

    if (!origin) {
      return { ok: false, error: `Не похоже на адрес сайта: ${part}` };
    }
    if (!origins.includes(origin)) {
      origins.push(origin);
    }
  }
  if (!origins.length || origins.length > 10) {
    return { ok: false, error: "Укажите от 1 до 10 адресов сайтов, где будет кнопка." };
  }
  const rows = await db.query<CallWidget>(
    `INSERT INTO call_widgets (owner_user_id, public_id, title, allowed_origins, enabled) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (owner_user_id) DO UPDATE SET title = EXCLUDED.title, allowed_origins = EXCLUDED.allowed_origins,
       enabled = EXCLUDED.enabled
     RETURNING ${WIDGET_COLUMNS}`,
    [ownerUserId, randomBytes(8).toString("hex"), title, origins, input.enabled],
  );

  return { ok: true, widget: rows[0] };
}

/** Операторы: владелец и участники его команды. */
export async function callOperators(db: Db, ownerUserId: string): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `SELECT m.user_id::text AS id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE t.owner_user_id = $1`,
    [ownerUserId],
  );
  const ids = rows.map(r => r.id);

  return ids.includes(ownerUserId) ? ids : [ownerUserId, ...ids];
}

/** Владелец кнопки, чьим оператором является пользователь: свой или владельца команды. */
export async function operatorOwnerOf(db: Db, userId: string): Promise<string> {
  const rows = await db.query<{ owner: string }>(
    `SELECT t.owner_user_id::text AS owner FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1`,
    [userId],
  );

  return rows[0]?.owner ?? userId;
}

/** Помечает пропущенными звонки без ответа и ушедших посетителей. */
async function expireCalls(db: Db, ownerUserId: string, now: Date): Promise<void> {
  await db.query(
    `UPDATE call_requests SET status = CASE WHEN last_seen_at < $3 THEN 'canceled' ELSE 'missed' END
      WHERE owner_user_id = $1 AND status = 'waiting' AND (created_at < $2 OR last_seen_at < $3)`,
    [ownerUserId, new Date(now.getTime() - CALL_WAIT_MIN * 60_000), new Date(now.getTime() - VISITOR_GONE_SEC * 1000)],
  );
}

export type StartCallResult =
  | { ok: true; visitorToken: string }
  | { ok: false; error: string };

export async function startCall(
  db: Db,
  config: AppConfig,
  channels: NotifyChannels,
  widget: CallWidget,
  input: { name: string; contact: string; pageUrl: string; ip: string | null },
  now = new Date(),
): Promise<StartCallResult> {
  if (!widget.enabled || !(await widgetAllowed(db, config, widget.ownerUserId, now))) {
    return { ok: false, error: "Звонки сейчас не принимаются." };
  }
  const name = input.name.trim().slice(0, 80);

  if (!name) {
    return { ok: false, error: "Как к вам обращаться?" };
  }
  await expireCalls(db, widget.ownerUserId, now);
  const waiting = await db.query<{ total: string; ip: string }>(
    `SELECT count(*)::text AS total, count(*) FILTER (WHERE ip = $2)::text AS ip FROM call_requests
      WHERE owner_user_id = $1 AND status = 'waiting'`,
    [widget.ownerUserId, input.ip],
  );

  if (Number(waiting[0].total) >= MAX_WAITING_PER_WIDGET || (input.ip && Number(waiting[0].ip) >= MAX_WAITING_PER_IP)) {
    return { ok: false, error: "Сейчас все операторы заняты. Попробуйте через несколько минут." };
  }
  const pageUrl = widget.allowedOrigins.some(o => input.pageUrl.startsWith(`${o}/`) || input.pageUrl === o) ? input.pageUrl.slice(0, 500) : "";
  const visitorToken = randomBytes(24).toString("base64url");
  const publicId = randomBytes(9).toString("base64url");

  await db.query(
    `INSERT INTO call_requests (public_id, owner_user_id, name, contact, page_url, room, status, visitor_token_hash, ip,
       created_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'waiting', $7, $8, $9, $9)`,
    [publicId, widget.ownerUserId, name, input.contact.trim().slice(0, 100), pageUrl, generateRoomName(), hashToken(visitorToken),
      input.ip, now],
  );
  for (const operator of await callOperators(db, widget.ownerUserId)) {
    await notifyUser(db, channels, operator, {
      text: `📞 Звонок с сайта: ${name}${pageUrl ? ` (${pageUrl})` : ""}. Кто первым примет — тот и разговаривает.`,
      buttons: [[ { text: "Открыть очередь", url: `${config.appUrl}/account/calls` } ]],
    });
  }

  return { ok: true, visitorToken };
}

export interface VisitorStatus {
  status: CallStatus;
  position: number;
  url?: string;
}

/** Статус для окна посетителя (опрос раз в несколько секунд); заодно отмечает, что посетитель ждёт. */
export async function visitorStatus(db: Db, config: AppConfig, visitorToken: string, now = new Date()): Promise<VisitorStatus | null> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(visitorToken)) {
    return null;
  }
  const rows = await db.query<{ ownerUserId: string; room: string; status: CallStatus; createdAt: Date }>(
    `UPDATE call_requests SET last_seen_at = $2 WHERE visitor_token_hash = $1
     RETURNING owner_user_id::text AS "ownerUserId", room, status, created_at AS "createdAt"`,
    [hashToken(visitorToken), now],
  );
  const call = rows[0];

  if (!call) {
    return null;
  }
  if (call.status === "waiting") {
    await expireCalls(db, call.ownerUserId, now);
    const current = await db.query<{ status: CallStatus }>("SELECT status FROM call_requests WHERE visitor_token_hash = $1", [
      hashToken(visitorToken),
    ]);

    if (current[0].status !== "waiting") {
      return { status: current[0].status, position: 0 };
    }
    const ahead = await db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM call_requests WHERE owner_user_id = $1 AND status = 'waiting' AND created_at < $2",
      [call.ownerUserId, call.createdAt],
    );

    return { status: "waiting", position: Number(ahead[0].n) + 1 };
  }

  return { status: call.status, position: 0, ...(call.status === "accepted" ? { url: meetingUrl(config, call.room) } : {}) };
}

export async function cancelCall(db: Db, visitorToken: string): Promise<void> {
  if (/^[A-Za-z0-9_-]{32}$/.test(visitorToken)) {
    await db.query("UPDATE call_requests SET status = 'canceled' WHERE visitor_token_hash = $1 AND status = 'waiting'", [
      hashToken(visitorToken),
    ]);
  }
}

/** Очередь и последние звонки для операторов. */
export async function listCalls(db: Db, operatorUserId: string, now = new Date()): Promise<{ waiting: CallRequest[]; recent: CallRequest[] }> {
  const owner = await operatorOwnerOf(db, operatorUserId);

  await expireCalls(db, owner, now);
  const rows = await db.query<CallRequest>(
    `SELECT ${CALL_COLUMNS} FROM call_requests c LEFT JOIN users u ON u.id = c.operator_user_id
      WHERE c.owner_user_id = $1 AND (c.status = 'waiting' OR c.created_at > $2)
      ORDER BY c.created_at`,
    [owner, new Date(now.getTime() - 7 * 24 * 60 * 60_000)],
  );

  return { waiting: rows.filter(r => r.status === "waiting"), recent: rows.filter(r => r.status !== "waiting").reverse().slice(0, 50) };
}

/** Оператор принимает звонок. Возвращает комнату, если успел первым. */
export async function acceptCall(db: Db, config: AppConfig, operatorUserId: string, publicId: string, now = new Date()): Promise<string | null> {
  const owner = await operatorOwnerOf(db, operatorUserId);

  await expireCalls(db, owner, now);
  const rows = await db.query<{ room: string }>(
    `UPDATE call_requests SET status = 'accepted', operator_user_id = $3, accepted_at = $4
      WHERE public_id = $1 AND owner_user_id = $2 AND status = 'waiting' RETURNING room`,
    [publicId, owner, operatorUserId, now],
  );
  const room = rows[0]?.room ?? null;

  if (room) {
    // Запись и статистика — оператору, брендинг — компании.
    await recordOrganizerRoom(db, room, operatorUserId, now);
    await recordBrandedRoom(db, config, room, owner, now);
  }

  return room;
}

/** Скрипт кнопки для сайта клиента. Открывает окно звонка на my.chusoft.ru (камера и микрофон — на нашем домене). */
export function widgetScript(config: AppConfig, widget: CallWidget): string {
  const callUrl = `${config.appUrl}/call/${widget.publicId}`;

  return `(function () {
  if (window.__chusoftCallWidget) { return; }
  window.__chusoftCallWidget = true;
  var ORIGINS = ${JSON.stringify(widget.allowedOrigins)};
  if (ORIGINS.indexOf(window.location.origin) === -1) { return; }
  var button = document.createElement("button");
  button.type = "button";
  button.textContent = ${JSON.stringify(`📹 ${widget.title}`)};
  button.setAttribute("aria-label", ${JSON.stringify(widget.title)});
  button.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:2147483000;padding:12px 18px;border:0;border-radius:24px;" +
    "background:#1e5bd8;color:#fff;font:600 15px/1.2 system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer";
  button.addEventListener("click", function () {
    var url = ${JSON.stringify(callUrl)} + "?page=" + encodeURIComponent(window.location.href);
    var popup = window.open(url, "chusoft-call", "width=480,height=640");
    if (!popup) { window.location.href = url; }
  });
  (document.body || document.documentElement).appendChild(button);
})();
`;
}
