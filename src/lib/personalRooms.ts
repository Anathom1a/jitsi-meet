import type { Db } from "./db";

/**
 * Постоянные комнаты: личный адрес meet.chusoft.ru/<name>, закреплённый за аккаунтом.
 * Владелец входит модератором (по JWT), остальные — гостями без прав модератора.
 * Зал ожидания и пароль применяет модуль Prosody mod_chusoft_plan_limits,
 * когда владелец входит в комнату.
 */
export interface PersonalRoom {
  userId: string;
  name: string;
  lobby: boolean;
  password: string | null;
}

export const ROOM_NAME_MIN = 4;
export const ROOM_NAME_MAX = 32;
export const ROOM_PASSWORD_MAX = 32;

/** Адреса, занятые Jitsi, кабинетом и служебными компонентами. */
const RESERVED = new Set([
  "about", "account", "admin", "administrator", "api", "app", "billing", "blog", "chusoft", "colibri-ws",
  "conference", "conference-request", "config", "css", "dev", "dialin", "external-api", "focus", "fonts",
  "guest", "health", "help", "http-bind", "images", "interface-config", "jibri", "jicofo", "jigasi", "jitsi",
  "jvb", "lang", "libs", "login", "logout", "meet", "moderator", "pay", "prosody", "recorder", "register",
  "room", "rooms", "root", "security", "settings", "sounds", "static", "status", "support", "system",
  "test", "visitors", "xmpp-websocket",
]);

/** Шаблон автоматически сгенерированных имён (generateRoomName в meet.ts). */
const GENERATED = /^(vstrecha|sozvon|planerka|obsuzhdenie|razgovor)-[0-9a-f]{4}-/;

/** Префикс комнат встраивания (embedRoomPrefix в embed.ts): c<id аккаунта>-. */
const EMBED = /^c\d+-/;

/** Комнаты вебинаров (WEBINAR_PREFIX в webinars.ts): ими управляет mod_chusoft_webinar. */
const WEBINAR = /^vebinar-/;

export type RoomNameError = "format" | "length" | "reserved";

/**
 * Проверяет имя постоянной комнаты. Возвращает нормализованное имя или код ошибки.
 * Правила: латиница в нижнем регистре, цифры и дефис, 4–32 символа, начинается с буквы.
 */
export function validateRoomName(input: string): { name: string } | { error: RoomNameError } {
  const name = input.trim().toLowerCase();

  if (name.length < ROOM_NAME_MIN || name.length > ROOM_NAME_MAX) {
    return { error: "length" };
  }
  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(name) || name.includes("--")) {
    return { error: "format" };
  }
  if (RESERVED.has(name) || GENERATED.test(name) || EMBED.test(name) || WEBINAR.test(name)) {
    return { error: "reserved" };
  }

  return { name };
}

export function normalizeRoomPassword(input: string | null | undefined): string | null {
  const password = (input ?? "").trim();

  return password ? password.slice(0, ROOM_PASSWORD_MAX) : null;
}

interface RoomRow {
  userId: string;
  name: string;
  lobby: boolean;
  password: string | null;
}

const COLUMNS = `user_id::text AS "userId", name, lobby, password`;

export async function getRoomByUser(db: Db, userId: string): Promise<PersonalRoom | null> {
  const rows = await db.query<RoomRow>(`SELECT ${COLUMNS} FROM personal_rooms WHERE user_id = $1`, [userId]);

  return rows[0] ?? null;
}

export async function getRoomByName(db: Db, name: string): Promise<PersonalRoom | null> {
  const rows = await db.query<RoomRow>(`SELECT ${COLUMNS} FROM personal_rooms WHERE name = $1`, [name]);

  return rows[0] ?? null;
}

export type SaveRoomResult = { room: PersonalRoom } | { error: RoomNameError | "taken" };

/**
 * Закрепляет или переименовывает постоянную комнату пользователя и сохраняет настройки.
 * Право на комнату (платный тариф) проверяет вызывающий код.
 */
export async function saveRoom(
  db: Db,
  userId: string,
  input: { name: string; lobby: boolean; password: string | null },
): Promise<SaveRoomResult> {
  const checked = validateRoomName(input.name);

  if ("error" in checked) {
    return checked;
  }
  const owner = await getRoomByName(db, checked.name);

  if (owner && owner.userId !== userId) {
    return { error: "taken" };
  }
  try {
    const rows = await db.query<RoomRow>(
      `INSERT INTO personal_rooms (user_id, name, lobby, password) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET
         name = EXCLUDED.name, lobby = EXCLUDED.lobby, password = EXCLUDED.password, updated_at = now()
       RETURNING ${COLUMNS}`,
      [userId, checked.name, input.lobby, normalizeRoomPassword(input.password)],
    );

    return { room: rows[0] };
  } catch (error) {
    // Имя заняли одновременно с нами (уникальный индекс).
    if ((error as { code?: string }).code === "23505") {
      return { error: "taken" };
    }
    throw error;
  }
}

export async function releaseRoom(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM personal_rooms WHERE user_id = $1", [userId]);
}

export type RoomAccess = { role: "owner"; room: PersonalRoom } | { role: "guest"; room: PersonalRoom } | { role: "free" };

/**
 * Кто входит в комнату с этим именем: владелец постоянной комнаты, гость чужой постоянной комнаты
 * или обычная (свободная) комната, где организатором может быть любой.
 */
export async function getRoomAccess(db: Db, name: string, userId: string): Promise<RoomAccess> {
  const room = await getRoomByName(db, name);

  if (!room) {
    return { role: "free" };
  }

  return room.userId === userId ? { role: "owner", room } : { role: "guest", room };
}
