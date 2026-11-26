import { randomBytes } from "node:crypto";

import { getAccount } from "./billing";
import { recordOrganizerRoom } from "./branding";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { generateRoomName, meetingUrl } from "./meet";
import { encryptionAvailable, open, seal } from "./secretBox";
import { createZip, solidPng } from "./zip";

/**
 * Интеграции с Битрикс24 и amoCRM.
 *
 * Подключение: Битрикс24 — входящий вебхук портала с правами crm (https://<портал>/rest/<id>/<код>/), amoCRM —
 * поддомен и долгосрочный токен приватной интеграции. Секреты хранятся зашифрованными (DATA_ENCRYPTION_KEY).
 *
 * Кнопка «Создать встречу» в карточке:
 *   - Битрикс24 — локальное приложение портала; при установке оно регистрирует встройки CRM_DEAL/LEAD/CONTACT_DETAIL_TOOLBAR
 *     (пункт меню верхней кнопки карточки), обработчик встройки открывает страницу кабинета /crm/create;
 *   - amoCRM — виджет (архив из кабинета) в правой колонке карточки сделки (lcard-1).
 * Страница /crm/create требует входа в кабинет, создаёт встречу и пишет в карточку комментарий со ссылками.
 * Когда готовы запись и ИИ-конспект встречи, они тоже уходят комментарием в ту же карточку.
 */

export type CrmKind = "bitrix24" | "amocrm";
export type CrmEntity = "deal" | "lead" | "contact";

export const CRM_NAMES: Record<CrmKind, string> = { bitrix24: "Битрикс24", amocrm: "amoCRM" };

export interface CrmConnection {
  publicId: string;
  userId: string;
  kind: CrmKind;
  /** Битрикс24 — хост портала, amoCRM — хост аккаунта */
  host: string;
}

/** Отправка запроса к CRM. Подменяется в тестах. */
export type CrmFetch = typeof fetch;

export type CrmError = "plan_required" | "encryption" | "url" | "token" | "unreachable" | "scope";

const COLUMNS = `public_id AS "publicId", user_id::text AS "userId", kind, host`;

function isPublicHost(host: string): boolean {
  return host.includes(".") && !/^[\d.]+$/.test(host) && !host.includes(":") && !/(^|\.)(localhost|local|internal)$/.test(host);
}

/** Входящий вебхук Битрикс24: https://<портал>/rest/<id пользователя>/<код>/ → базовый адрес без метода. */
export function parseBitrixWebhook(input: string): { base: string; host: string } | null {
  try {
    const url = new URL(input.trim());
    const match = /^\/rest\/(\d+)\/([A-Za-z0-9]{8,64})\/?/.exec(url.pathname);

    if (url.protocol !== "https:" || !match || !isPublicHost(url.hostname)) {
      return null;
    }

    return { base: `https://${url.hostname}/rest/${match[1]}/${match[2]}/`, host: url.hostname };
  } catch {
    return null;
  }
}

/** Аккаунт amoCRM: «romashka», «romashka.amocrm.ru», «https://romashka.kommo.com». */
export function parseAmoHost(input: string): string | null {
  const value = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

  if (/^[a-z0-9-]{2,63}$/.test(value)) {
    return `${value}.amocrm.ru`;
  }

  return /^[a-z0-9-]{2,63}\.(amocrm\.ru|amocrm\.com|kommo\.com)$/.test(value) ? value : null;
}

export async function listCrmConnections(db: Db, userId: string): Promise<CrmConnection[]> {
  return db.query<CrmConnection>(`SELECT ${COLUMNS} FROM crm_connections WHERE user_id = $1 ORDER BY kind`, [userId]);
}

export async function getCrmConnection(db: Db, publicId: string): Promise<CrmConnection | null> {
  if (!/^[0-9a-f]{16}$/.test(publicId)) {
    return null;
  }
  const rows = await db.query<CrmConnection>(`SELECT ${COLUMNS} FROM crm_connections WHERE public_id = $1`, [publicId]);

  return rows[0] ?? null;
}

async function secretOf(db: Db, config: AppConfig, publicId: string): Promise<string> {
  const rows = await db.query<{ sealed: string }>("SELECT secret_sealed AS sealed FROM crm_connections WHERE public_id = $1", [publicId]);

  return open(config.dataEncryptionKey, rows[0].sealed);
}

async function canIntegrate(db: Db, config: AppConfig, userId: string, now: Date): Promise<boolean> {
  return (await getAccount(db, config, userId, now)).plan.features.crm;
}

async function store(db: Db, config: AppConfig, userId: string, kind: CrmKind, host: string, secret: string, now: Date) {
  await db.query(
    `INSERT INTO crm_connections (public_id, user_id, kind, host, secret_sealed, created_at) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, kind) DO UPDATE SET host = EXCLUDED.host, secret_sealed = EXCLUDED.secret_sealed, created_at = EXCLUDED.created_at`,
    [randomBytes(8).toString("hex"), userId, kind, host, seal(config.dataEncryptionKey, secret), now],
  );
}

/** Подключает Битрикс24. Вебхук проверяется методом scope: нужны права crm. */
export async function connectBitrix24(
  db: Db,
  config: AppConfig,
  userId: string,
  webhookInput: string,
  fetchImpl: CrmFetch = fetch,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: CrmError }> {
  if (!encryptionAvailable(config.dataEncryptionKey)) {
    return { ok: false, error: "encryption" };
  }
  if (!(await canIntegrate(db, config, userId, now))) {
    return { ok: false, error: "plan_required" };
  }
  const webhook = parseBitrixWebhook(webhookInput);

  if (!webhook) {
    return { ok: false, error: "url" };
  }
  try {
    const res = await fetchImpl(`${webhook.base}scope.json`, { method: "POST", signal: AbortSignal.timeout(10_000) });
    const data = (await res.json().catch(() => ({}))) as { result?: unknown };

    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "token" };
    }
    if (!res.ok || !Array.isArray(data.result)) {
      return { ok: false, error: "unreachable" };
    }
    if (!data.result.includes("crm")) {
      return { ok: false, error: "scope" };
    }
  } catch {
    return { ok: false, error: "unreachable" };
  }
  await store(db, config, userId, "bitrix24", webhook.host, webhook.base, now);

  return { ok: true };
}

/** Подключает amoCRM. Токен проверяется запросом GET /api/v4/account. */
export async function connectAmoCrm(
  db: Db,
  config: AppConfig,
  userId: string,
  input: { account: string; token: string },
  fetchImpl: CrmFetch = fetch,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; error: CrmError }> {
  if (!encryptionAvailable(config.dataEncryptionKey)) {
    return { ok: false, error: "encryption" };
  }
  if (!(await canIntegrate(db, config, userId, now))) {
    return { ok: false, error: "plan_required" };
  }
  const host = parseAmoHost(input.account);
  const token = input.token.trim();

  if (!host) {
    return { ok: false, error: "url" };
  }
  if (!/^[A-Za-z0-9._-]{20,4000}$/.test(token)) {
    return { ok: false, error: "token" };
  }
  try {
    const res = await fetchImpl(`https://${host}/api/v4/account`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "token" };
    }
    if (!res.ok) {
      return { ok: false, error: "unreachable" };
    }
  } catch {
    return { ok: false, error: "unreachable" };
  }
  await store(db, config, userId, "amocrm", host, token, now);

  return { ok: true };
}

export async function disconnectCrm(db: Db, userId: string, kind: CrmKind): Promise<void> {
  await db.query("DELETE FROM crm_connections WHERE user_id = $1 AND kind = $2", [userId, kind]);
}

/** Пишет комментарий в карточку: таймлайн Битрикс24 или примечание amoCRM. */
export async function postCrmComment(
  db: Db,
  config: AppConfig,
  connection: CrmConnection,
  entity: { type: CrmEntity; id: string },
  text: string,
  fetchImpl: CrmFetch = fetch,
): Promise<void> {
  const secret = await secretOf(db, config, connection.publicId);
  const res =
    connection.kind === "bitrix24"
      ? await fetchImpl(`${secret}crm.timeline.comment.add.json`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fields: { ENTITY_ID: Number(entity.id), ENTITY_TYPE: entity.type, COMMENT: text } }),
          signal: AbortSignal.timeout(15_000),
        })
      : await fetchImpl(`https://${connection.host}/api/v4/${entity.type === "contact" ? "contacts" : "leads"}/${entity.id}/notes`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
          body: JSON.stringify([{ note_type: "common", params: { text } }]),
          signal: AbortSignal.timeout(15_000),
        });
  const data = (await res.json().catch(() => ({}))) as { error?: string };

  if (!res.ok || data.error) {
    throw new Error(`${connection.kind} comment: ${res.status} ${data.error ?? ""}`.trim());
  }
}

export function parseCrmEntity(kind: CrmKind, type: string | null, id: string | null): { type: CrmEntity; id: string } | null {
  const allowed: CrmEntity[] = kind === "bitrix24" ? ["deal", "lead", "contact"] : ["lead", "contact"];

  return type && allowed.includes(type as CrmEntity) && id && /^\d{1,15}$/.test(id) ? { type: type as CrmEntity, id } : null;
}

/**
 * Создаёт встречу из карточки CRM: комната за организатором (запись встречи достанется ему), связь с карточкой
 * и комментарий со ссылками. Ошибка CRM не мешает встрече: ссылки всё равно показываются.
 */
export async function createCrmMeeting(
  db: Db,
  config: AppConfig,
  userId: string,
  connection: CrmConnection,
  entity: { type: CrmEntity; id: string },
  fetchImpl: CrmFetch = fetch,
  now = new Date(),
): Promise<{ room: string; commented: boolean }> {
  const room = generateRoomName();

  await recordOrganizerRoom(db, room, userId, now);
  await db.query(
    "INSERT INTO crm_meetings (room, connection_id, entity_type, entity_id, created_at) VALUES ($1, $2, $3, $4, $5)",
    [room, connection.publicId, entity.type, entity.id, now],
  );
  let commented = true;

  try {
    await postCrmComment(db, config, connection, entity, [
      "Видеовстреча Чусофт встреча",
      `Ссылка для клиента: ${meetingUrl(config, room)}`,
      `Войти организатором: ${config.appUrl}/meet/${room}`,
    ].join("\n"), fetchImpl);
  } catch (error) {
    console.error("crm comment failed", connection.kind, error);
    commented = false;
  }

  return { room, commented };
}

/**
 * Запись или ИИ-конспект готовы: комментарий в карточки CRM, из которых создавалась встреча.
 * Ошибки только в лог: запись в кабинете уже есть.
 */
export async function notifyCrmAboutRecording(
  db: Db,
  config: AppConfig,
  room: string,
  part: { kind: "recording" } | { kind: "summary"; summary: string },
  fetchImpl: CrmFetch = fetch,
): Promise<number> {
  const links = await db.query<CrmConnection & { entityType: CrmEntity; entityId: string }>(
    `SELECT c.public_id AS "publicId", c.user_id::text AS "userId", c.kind, c.host,
            m.entity_type AS "entityType", m.entity_id AS "entityId"
       FROM crm_meetings m JOIN crm_connections c ON c.public_id = m.connection_id WHERE m.room = $1`,
    [room],
  );
  let sent = 0;

  for (const link of links) {
    const text =
      part.kind === "recording"
        ? `Запись видеовстречи «${room}» готова: ${config.appUrl}/account/recordings`
        : `ИИ-конспект видеовстречи «${room}» (составлен автоматически, может содержать неточности):\n\n${part.summary}`.slice(0, 20_000);

    try {
      await postCrmComment(db, config, link, { type: link.entityType, id: link.entityId }, text, fetchImpl);
      sent++;
    } catch (error) {
      console.error("crm recording comment failed", link.kind, room, error);
    }
  }

  return sent;
}

/** Чат встречи — в карточки CRM, из которых создавалась встреча. */
export async function notifyCrmChat(db: Db, config: AppConfig, room: string, chatText: string, fetchImpl: CrmFetch = fetch): Promise<number> {
  const links = await db.query<CrmConnection & { entityType: CrmEntity; entityId: string }>(
    `SELECT c.public_id AS "publicId", c.user_id::text AS "userId", c.kind, c.host,
            m.entity_type AS "entityType", m.entity_id AS "entityId"
       FROM crm_meetings m JOIN crm_connections c ON c.public_id = m.connection_id WHERE m.room = $1`,
    [room],
  );
  let sent = 0;

  for (const link of links) {
    try {
      await postCrmComment(db, config, link, { type: link.entityType, id: link.entityId },
        `Чат видеовстречи «${room}»:

${chatText}`.slice(0, 20_000), fetchImpl);
      sent++;
    } catch (error) {
      console.error("crm chat comment failed", link.kind, room, error);
    }
  }

  return sent;
}

// ---------- Битрикс24: локальное приложение ----------

export function bitrixAppUrls(config: AppConfig, connection: Pick<CrmConnection, "publicId">) {
  return {
    handler: `${config.appUrl}/crm/bitrix24/${connection.publicId}/placement`,
    install: `${config.appUrl}/crm/bitrix24/${connection.publicId}/install`,
  };
}

export const BITRIX_PLACEMENTS = ["CRM_DEAL_DETAIL_TOOLBAR", "CRM_LEAD_DETAIL_TOOLBAR", "CRM_CONTACT_DETAIL_TOOLBAR"] as const;

/** Страница установки: регистрирует встройки через BX24.callMethod в фрейме портала и завершает установку. */
export function bitrixInstallHtml(config: AppConfig, connection: Pick<CrmConnection, "publicId">): string {
  const { handler } = bitrixAppUrls(config, connection);
  const calls = BITRIX_PLACEMENTS.map(
    p => `[${JSON.stringify(p)}, {PLACEMENT: ${JSON.stringify(p)}, HANDLER: ${JSON.stringify(handler)}, TITLE: "Создать видеовстречу"}]`,
  ).join(",\n      ");

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Чусофт встреча</title>
<script src="//api.bitrix24.tech/api/v1/"></script></head>
<body style="font-family:system-ui,sans-serif;padding:24px"><p id="s">Устанавливаем кнопку «Создать видеовстречу»…</p>
<script>
BX24.init(function () {
  var calls = [
      ${calls}
  ];
  var left = calls.length;
  calls.forEach(function (c) {
    BX24.callMethod("placement.unbind", { PLACEMENT: c[0], HANDLER: c[1].HANDLER }, function () {
      BX24.callMethod("placement.bind", c[1], function () {
        if (--left === 0) {
          document.getElementById("s").textContent = "Готово: кнопка появится в меню карточек сделок, лидов и контактов.";
          BX24.installFinish();
        }
      });
    });
  });
});
</script></body></html>`;
}

/** Обработчик встройки: кнопка, которая открывает кабинет в новой вкладке (нужен вход в кабинет). */
export function bitrixPlacementHtml(config: AppConfig, connection: Pick<CrmConnection, "publicId">, placement: string, optionsJson: string): string {
  let entityId = "";

  try {
    const id = (JSON.parse(optionsJson) as { ID?: unknown }).ID;

    entityId = /^\d{1,15}$/.test(String(id)) ? String(id) : "";
  } catch {
    entityId = "";
  }
  const type = /^CRM_(DEAL|LEAD|CONTACT)_/.exec(placement)?.[1]?.toLowerCase() ?? "";
  const url = `${config.appUrl}/crm/create?c=${connection.publicId}&type=${type}&id=${entityId}`;
  const valid = Boolean(type && entityId);

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Чусофт встреча</title></head>
<body style="font-family:system-ui,sans-serif;padding:24px">
${valid
    ? `<p>Создайте видеовстречу для этой карточки: ссылка для клиента и запись встречи сохранятся в таймлайне.</p>
<p><a href="${url}" target="_blank" rel="noopener" style="display:inline-block;padding:10px 18px;background:#1e5bd8;color:#fff;border-radius:8px;text-decoration:none">Создать видеовстречу</a></p>`
    : "<p>Откройте кнопку из карточки сделки, лида или контакта.</p>"}
</body></html>`;
}

// ---------- amoCRM: виджет ----------

/** Архив виджета amoCRM: кнопка «Создать видеовстречу» в правой колонке карточки сделки. */
export function amoWidgetZip(config: AppConfig, connection: Pick<CrmConnection, "publicId">): Buffer {
  const createUrl = `${config.appUrl}/crm/create?c=${connection.publicId}&type=lead&id=`;
  const manifest = {
    widget: {
      name: "widget.name",
      description: "widget.description",
      short_description: "widget.short_description",
      version: "1.0.0",
      interface_version: 2,
      init_once: false,
      locale: ["ru"],
      installation: true,
      support: { link: "https://chusoft.ru/meet/help", email: "support@chusoft.ru" },
    },
    locations: ["lcard-1"],
    tour: {
      is_tour: true,
      tour_images: { ru: ["/images/tour_1_ru.png"] },
      tour_description: "widget.tour_description",
    },
    settings: {},
  };
  const i18n = {
    widget: {
      name: "Чусофт встреча",
      short_description: "Видеовстречи из карточки сделки",
      description: "Кнопка «Создать видеовстречу» в карточке сделки: ссылка для клиента, запись и ИИ-конспект встречи сохраняются в примечаниях.",
      tour_description: "Нажмите «Создать видеовстречу» в карточке сделки — ссылка для клиента появится в примечаниях.",
    },
  };
  const script = `define(["jquery"], function ($) {
  return function () {
    var self = this;
    var CREATE_URL = ${JSON.stringify(createUrl)};
    this.callbacks = {
      render: function () {
        var card = (AMOCRM.data && AMOCRM.data.current_card) || {};
        if (!card.id) { return true; }
        self.render_template({
          caption: { class_name: "chusoft-meet-caption" },
          body: "",
          render: '<div style="padding:8px 0"><a class="button-input button-input_blue" target="_blank" rel="noopener" ' +
            'style="display:inline-block;text-decoration:none" href="' + CREATE_URL + encodeURIComponent(card.id) + '">' +
            "Создать видеовстречу</a></div>"
        });
        return true;
      },
      init: function () { return true; },
      bind_actions: function () { return true; },
      settings: function () { return true; },
      onSave: function () { return true; },
      destroy: function () {}
    };
    return this;
  };
});
`;

  return createZip([
    { name: "manifest.json", data: JSON.stringify(manifest, null, 2) },
    { name: "script.js", data: script },
    { name: "i18n/ru.json", data: JSON.stringify(i18n, null, 2) },
    { name: "images/logo_main.png", data: solidPng(400, 272, "#1e5bd8") },
    { name: "images/logo_small.png", data: solidPng(108, 108, "#1e5bd8") },
    { name: "images/logo.png", data: solidPng(130, 100, "#1e5bd8") },
    { name: "images/logo_medium.png", data: solidPng(240, 84, "#1e5bd8") },
    { name: "images/logo_min.png", data: solidPng(84, 84, "#1e5bd8") },
    { name: "images/logo_dp.png", data: solidPng(174, 109, "#1e5bd8") },
    { name: "images/tour_1_ru.png", data: solidPng(800, 500, "#0b1220") },
  ]);
}
