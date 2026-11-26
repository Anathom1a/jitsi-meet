import { randomBytes } from "node:crypto";

import { getAccount } from "./billing";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { embedRoomPrefix } from "./embed";
import { sanitizeRoomName } from "./meet";

/**
 * Брендинг компании (тариф «Бизнес»): логотип, фон и цвета в комнатах владельца и его команды,
 * фирменный виртуальный фон для сотрудников.
 *
 * Jitsi запрашивает брендинг по адресу config.brandingDataUrl с параметром conferenceFqn
 * (chusoft-meet/chusoft/deploy/web/custom-config.js). Владелец комнаты определяется так:
 * постоянная комната → вебинар → комната встраивания (c<id>-…) → разовая комната, в которую
 * организатор входил из кабинета (branded_rooms) → запланированная встреча.
 * Участник команды получает брендинг владельца команды. Остальным — брендинг Чусофт встречи.
 */

export const LOGO_MAX_BYTES = 300 * 1024;
export const BACKGROUND_MAX_BYTES = 2 * 1024 * 1024;
/** Виртуальный фон камеры: Jitsi растягивает его под кадр, Full HD достаточно. */
export const VIRTUAL_BACKGROUND_MAX_BYTES = 2 * 1024 * 1024;
/** Подпись фона компании: ключ перевода virtualBackground.companyBackground в chusoft-meet. */
export const VIRTUAL_BACKGROUND_TOOLTIP = "companyBackground";
/** Сколько дней разовая комната остаётся за организатором с брендингом. */
export const BRANDED_ROOM_TTL_DAYS = 30;

export const DEFAULT_ACCENT = "#1e5bd8";
export const DEFAULT_BACKGROUND = "#0b1220";

export type ImageKind = "logo" | "background" | "virtual";
export const IMAGE_KINDS: readonly ImageKind[] = ["logo", "background", "virtual"];

export function isImageKind(value: unknown): value is ImageKind {
  return typeof value === "string" && (IMAGE_KINDS as readonly string[]).includes(value);
}

/** Колонки таблицы brandings для картинки. Имена не из пользовательского ввода. */
const IMAGE_COLUMNS: Record<ImageKind, { data: string; type: string }> = {
  logo: { data: "logo", type: "logo_type" },
  background: { data: "background", type: "background_type" },
  virtual: { data: "virtual_background", type: "virtual_background_type" },
};

const IMAGE_MAX_BYTES: Record<ImageKind, number> = {
  logo: LOGO_MAX_BYTES,
  background: BACKGROUND_MAX_BYTES,
  virtual: VIRTUAL_BACKGROUND_MAX_BYTES,
};
export type ImageType = "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";

export interface Branding {
  userId: string;
  publicId: string;
  accentColor: string | null;
  backgroundColor: string | null;
  logoClickUrl: string | null;
  logoType: ImageType | null;
  backgroundType: ImageType | null;
  virtualBackgroundType: ImageType | null;
  /** Включать фирменный виртуальный фон сотрудникам автоматически (они могут выбрать другой) */
  virtualBackgroundDefault: boolean;
  updatedAt: Date;
}

export type BrandingError = "plan_required" | "color" | "url" | "image_type" | "image_size";

/** Ответ для Jitsi: поля SET_DYNAMIC_BRANDING_DATA (react/features/dynamic-branding). */
export interface JitsiBranding {
  backgroundColor: string;
  backgroundImageUrl?: string;
  logoClickUrl: string;
  logoImageUrl: string;
  inviteDomain: string;
  customTheme: { palette: Record<string, string> };
  /** Виртуальные фоны: фон компании первым, за ним стандартные фоны Jitsi (company-background в chusoft-meet). */
  virtualBackgrounds?: Array<{ src: string; tooltip: string }>;
}

const COLOR_RE = /^#[0-9a-f]{6}$/;

export function normalizeColor(input: string | null | undefined): string | null | "invalid" {
  const value = (input ?? "").trim().toLowerCase();

  if (!value) {
    return null;
  }

  return COLOR_RE.test(value) ? value : "invalid";
}

/** Ссылка по клику на логотип: только https, до 300 символов. */
export function normalizeUrl(input: string | null | undefined): string | null | "invalid" {
  const value = (input ?? "").trim();

  if (!value) {
    return null;
  }
  if (value.length > 300) {
    return "invalid";
  }
  try {
    const url = new URL(value);

    return url.protocol === "https:" && url.hostname.includes(".") ? url.toString() : "invalid";
  } catch {
    return "invalid";
  }
}

/** Тип картинки по содержимому, а не по тому, что прислал браузер. SVG — только для логотипа. */
export function detectImageType(bytes: Uint8Array, kind: ImageKind): ImageType | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(1, 4) === "PNG") {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    return "image/webp";
  }
  if (kind === "logo") {
    const head = new TextDecoder().decode(bytes.subarray(0, 1024)).replace(/^﻿/, "").trimStart();

    if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) {
      return "image/svg+xml";
    }
  }

  return null;
}

function mix(hex: string, target: number, amount: number): string {
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

  return `#${channels
    .map(c => Math.round(c + (target - c) * amount).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** Палитра кнопок Jitsi из одного фирменного цвета: светлее при наведении, темнее при нажатии. */
export function accentPalette(accent: string): Record<string, string> {
  const hover = mix(accent, 255, 0.15);
  const active = mix(accent, 0, 0.2);

  return {
    action01: accent,
    hover01: hover,
    active01: active,
    action04: accent,
    action05: hover,
    action06: active,
    action09: hover,
    icon04: active,
    focus01: mix(accent, 255, 0.8),
  };
}

/** Брендинг по умолчанию — как chusoft-meet/chusoft/branding/branding.json. */
export function defaultBranding(config: AppConfig): JitsiBranding {
  return {
    backgroundColor: "#0B1220",
    logoClickUrl: config.meetUrl,
    logoImageUrl: `${config.meetUrl}/images/watermark.svg`,
    inviteDomain: config.meetDomain,
    customTheme: {
      palette: {
        action01: "#1E5BD8",
        hover01: "#3A73E3",
        active01: "#1747AD",
        action04: "#1E5BD8",
        action05: "#3A73E3",
        action06: "#1747AD",
        action09: "#3A73E3",
        icon04: "#1747AD",
        focus01: "#D2DEF8",
      },
    },
  };
}

export function imageUrl(config: AppConfig, branding: Branding, kind: ImageKind): string {
  return `${config.appUrl}/api/branding/${branding.publicId}/${kind}?v=${branding.updatedAt.getTime()}`;
}

export function toJitsiBranding(config: AppConfig, branding: Branding): JitsiBranding {
  const base = defaultBranding(config);

  return {
    ...base,
    backgroundColor: branding.backgroundColor ?? base.backgroundColor,
    ...(branding.backgroundType ? { backgroundImageUrl: imageUrl(config, branding, "background") } : {}),
    logoClickUrl: branding.logoClickUrl ?? base.logoClickUrl,
    logoImageUrl: branding.logoType ? imageUrl(config, branding, "logo") : base.logoImageUrl,
    customTheme: branding.accentColor ? { palette: accentPalette(branding.accentColor) } : base.customTheme,
    ...(branding.virtualBackgroundType
      ? { virtualBackgrounds: [{ src: imageUrl(config, branding, "virtual"), tooltip: VIRTUAL_BACKGROUND_TOOLTIP }] }
      : {}),
  };
}

const SELECT = `SELECT user_id::text AS "userId", public_id AS "publicId", accent_color AS "accentColor",
  background_color AS "backgroundColor", logo_click_url AS "logoClickUrl", logo_type AS "logoType",
  background_type AS "backgroundType", virtual_background_type AS "virtualBackgroundType",
  virtual_background_default AS "virtualBackgroundDefault", updated_at AS "updatedAt" FROM brandings`;

export async function getBranding(db: Db, userId: string): Promise<Branding | null> {
  const rows = await db.query<Branding>(`${SELECT} WHERE user_id = $1`, [userId]);

  return rows[0] ?? null;
}

async function ensureRow(db: Db, userId: string): Promise<void> {
  await db.query("INSERT INTO brandings (user_id, public_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING", [
    userId,
    randomBytes(8).toString("hex"),
  ]);
}

async function canBrand(db: Db, config: AppConfig, userId: string, now: Date): Promise<boolean> {
  const account = await getAccount(db, config, userId, now);

  // Участник команды пользуется брендингом владельца команды, а не настраивает свой.
  return account.plan.features.branding && !account.viaTeam;
}

export async function saveBrandingSettings(
  db: Db,
  config: AppConfig,
  userId: string,
  input: { accentColor?: string; backgroundColor?: string; logoClickUrl?: string; virtualBackgroundDefault?: boolean },
  now = new Date(),
): Promise<{ ok: true } | { error: BrandingError }> {
  if (!(await canBrand(db, config, userId, now))) {
    return { error: "plan_required" };
  }
  const accent = normalizeColor(input.accentColor);
  const background = normalizeColor(input.backgroundColor);
  const url = normalizeUrl(input.logoClickUrl);

  if (accent === "invalid" || background === "invalid") {
    return { error: "color" };
  }
  if (url === "invalid") {
    return { error: "url" };
  }
  await ensureRow(db, userId);
  await db.query(
    `UPDATE brandings SET accent_color = $2, background_color = $3, logo_click_url = $4, updated_at = $5,
       virtual_background_default = $6 WHERE user_id = $1`,
    [userId, accent, background, url, now, input.virtualBackgroundDefault ?? true],
  );

  return { ok: true };
}

export async function saveBrandingImage(
  db: Db,
  config: AppConfig,
  userId: string,
  kind: ImageKind,
  bytes: Uint8Array,
  now = new Date(),
): Promise<{ ok: true } | { error: BrandingError }> {
  if (!(await canBrand(db, config, userId, now))) {
    return { error: "plan_required" };
  }
  if (!bytes.length || bytes.length > IMAGE_MAX_BYTES[kind]) {
    return { error: "image_size" };
  }
  const type = detectImageType(bytes, kind);

  if (!type) {
    return { error: "image_type" };
  }
  await ensureRow(db, userId);
  const column = IMAGE_COLUMNS[kind];

  await db.query(`UPDATE brandings SET ${column.data} = $2, ${column.type} = $3, updated_at = $4 WHERE user_id = $1`, [
    userId,
    Buffer.from(bytes),
    type,
    now,
  ]);

  return { ok: true };
}

export async function removeBrandingImage(db: Db, userId: string, kind: ImageKind, now = new Date()): Promise<void> {
  const column = IMAGE_COLUMNS[kind];

  await db.query(`UPDATE brandings SET ${column.data} = NULL, ${column.type} = NULL, updated_at = $2 WHERE user_id = $1`, [
    userId,
    now,
  ]);
}

export async function resetBranding(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM brandings WHERE user_id = $1", [userId]);
}

export async function getBrandingImage(
  db: Db,
  publicId: string,
  kind: ImageKind,
): Promise<{ bytes: Uint8Array; type: ImageType } | null> {
  if (!/^[0-9a-f]{16}$/.test(publicId)) {
    return null;
  }
  const column = IMAGE_COLUMNS[kind];
  const rows = await db.query<{ bytes: Uint8Array | null; type: ImageType | null }>(
    `SELECT ${column.data} AS bytes, ${column.type} AS type FROM brandings WHERE public_id = $1`,
    [publicId],
  );
  const row = rows[0];

  return row?.bytes && row.type ? { bytes: new Uint8Array(row.bytes), type: row.type } : null;
}

/** Чей брендинг у пользователя: участник команды — владельца команды, остальные — свой. */
async function brandOwnerOf(db: Db, userId: string): Promise<string> {
  const rows = await db.query<{ owner: string }>(
    `SELECT t.owner_user_id::text AS owner FROM team_members m JOIN teams t ON t.id = m.team_id
      WHERE m.user_id = $1 AND m.role = 'member'`,
    [userId],
  );

  return rows[0]?.owner ?? userId;
}

/** Брендинг, который действует для пользователя сейчас (свой или команды), если тариф его разрешает. */
export async function effectiveBranding(db: Db, config: AppConfig, userId: string, now = new Date()): Promise<Branding | null> {
  const owner = await brandOwnerOf(db, userId);
  const branding = await getBranding(db, owner);

  if (!branding) {
    return null;
  }
  const account = await getAccount(db, config, owner, now);

  return account.plan.features.branding && !account.viaTeam ? branding : null;
}

/**
 * Фирменный виртуальный фон, который включается сотруднику автоматически: свой или владельца команды.
 * Уходит в JWT (context.chusoft_background), поэтому работает в любой комнате, а не только в комнатах компании.
 */
export async function companyBackgroundUrl(db: Db, config: AppConfig, userId: string, now = new Date()): Promise<string | null> {
  const branding = await effectiveBranding(db, config, userId, now);

  return branding?.virtualBackgroundType && branding.virtualBackgroundDefault ? imageUrl(config, branding, "virtual") : null;
}

/**
 * Запоминает разовую комнату за организатором, если у него есть брендинг:
 * так брендинг увидят и гости, которые придут по ссылке.
 */
export async function recordBrandedRoom(db: Db, config: AppConfig, room: string, userId: string, now = new Date()): Promise<void> {
  if (!(await effectiveBranding(db, config, userId, now))) {
    return;
  }
  await db.query(
    `INSERT INTO branded_rooms (room, user_id, used_at) VALUES ($1, $2, $3)
     ON CONFLICT (room) DO UPDATE SET user_id = EXCLUDED.user_id, used_at = EXCLUDED.used_at`,
    [room, userId, now],
  );
}

/** Запоминает разовую комнату за организатором, который открыл её из кабинета (владелец записи встречи). */
export async function recordOrganizerRoom(db: Db, room: string, userId: string, now = new Date()): Promise<void> {
  await db.query(
    `INSERT INTO organizer_rooms (room, user_id, used_at) VALUES ($1, $2, $3)
     ON CONFLICT (room) DO UPDATE SET user_id = EXCLUDED.user_id, used_at = EXCLUDED.used_at`,
    [room, userId, now],
  );
}

/** Имя комнаты из conferenceFqn Jitsi: «room» или «tenant/room». */
export function roomFromFqn(fqn: string | null): string | null {
  if (!fqn) {
    return null;
  }
  let last = fqn.split("/").pop() ?? "";

  try {
    last = decodeURIComponent(last);
  } catch {
    return null;
  }
  const room = sanitizeRoomName(last);

  // sanitizeRoomName вырезает лишнее; комнату с изменённым именем не считаем той же самой.
  return room && room === last.toLowerCase() ? room : null;
}

/**
 * Владелец комнаты: постоянная комната, вебинар, встраивание, разовая комната из кабинета
 * или запланированная встреча. По нему выбирается брендинг и кому отдать запись встречи.
 */
export async function roomOwner(db: Db, room: string, now: Date): Promise<string | null> {
  const personal = await db.query<{ id: string }>("SELECT user_id::text AS id FROM personal_rooms WHERE name = $1", [room]);

  if (personal[0]) {
    return personal[0].id;
  }
  const webinar = await db.query<{ id: string }>("SELECT owner_user_id::text AS id FROM webinars WHERE room = $1", [room]);

  if (webinar[0]) {
    return webinar[0].id;
  }
  const embed = /^c(\d+)-/.exec(room);

  if (embed && room.startsWith(embedRoomPrefix(embed[1]))) {
    return embed[1];
  }
  const since = new Date(now.getTime() - BRANDED_ROOM_TTL_DAYS * 24 * 60 * 60 * 1000);
  const branded = await db.query<{ id: string }>(
    "SELECT user_id::text AS id FROM branded_rooms WHERE room = $1 AND used_at > $2",
    [room, since],
  );

  if (branded[0]) {
    return branded[0].id;
  }
  const organizer = await db.query<{ id: string }>(
    "SELECT user_id::text AS id FROM organizer_rooms WHERE room = $1 AND used_at > $2",
    [room, since],
  );

  if (organizer[0]) {
    return organizer[0].id;
  }
  const scheduled = await db.query<{ id: string }>(
    `SELECT user_id::text AS id FROM scheduled_meetings
      WHERE room = $1 AND canceled_at IS NULL AND starts_at > $2 ORDER BY starts_at LIMIT 1`,
    [room, new Date(now.getTime() - 24 * 60 * 60 * 1000)],
  );

  return scheduled[0]?.id ?? null;
}

/** Брендинг для комнаты Jitsi: компании владельца комнаты или Чусофт встречи по умолчанию. */
export async function brandingForRoom(db: Db, config: AppConfig, fqn: string | null, now = new Date()): Promise<JitsiBranding> {
  const room = roomFromFqn(fqn);
  const owner = room ? await roomOwner(db, room, now) : null;
  const branding = owner ? await effectiveBranding(db, config, owner, now) : null;

  return branding ? toJitsiBranding(config, branding) : defaultBranding(config);
}
